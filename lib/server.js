import crypto from "crypto";
import { neon } from "@neondatabase/serverless";
import { sha256, balanceOf } from "./pure.js";

export const PI_API = "https://api.minepi.com/v2";

let sqlClient = null;

export function getSql() {
  if (!process.env.DATABASE_URL) {
    throw Object.assign(new Error("database_not_configured"), { status: 500 });
  }
  if (!sqlClient) sqlClient = neon(process.env.DATABASE_URL);
  return sqlClient;
}

export function isSandbox() {
  // Fail safe: anything other than the exact string "false" stays on Testnet.
  return process.env.PI_SANDBOX !== "false";
}

export function sendError(res, error) {
  const status = Number(error?.status) || 500;
  if (status >= 500) console.error(error);
  return res.status(status).json({ error: status >= 500 ? "internal_error" : error.message });
}

export function assertSameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return;
  let originHost;
  try {
    originHost = new URL(origin).host;
  } catch {
    throw Object.assign(new Error("bad_origin"), { status: 403 });
  }
  const isPiOrigin = /(^|\.)(pinet\.com|minepi\.com)$/.test(originHost);
  if (originHost !== req.headers.host && !isPiOrigin) {
    throw Object.assign(new Error("bad_origin"), { status: 403 });
  }
}

export function clientIp(req) {
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return forwarded || req.socket?.remoteAddress || "unknown";
}

/** Fixed-window, database-backed rate limit shared across serverless instances. */
export async function checkRateLimit(action, identifier, limit, windowSeconds) {
  const sql = getSql();
  const key = sha256(`${action}:${identifier}`);
  const rows = await sql`
    insert into rate_limits (key, window_start, count)
    values (${key}, now(), 1)
    on conflict (key) do update set
      count = case
        when rate_limits.window_start < now() - make_interval(secs => ${windowSeconds})
        then 1 else rate_limits.count + 1 end,
      window_start = case
        when rate_limits.window_start < now() - make_interval(secs => ${windowSeconds})
        then now() else rate_limits.window_start end
    returning count`;
  if (rows[0].count > limit) {
    throw Object.assign(new Error("rate_limited"), { status: 429 });
  }
}

export async function verifyPiUser(req) {
  const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "").trim();
  if (!token) return null;
  const response = await fetch(`${PI_API}/me`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) return null;
  const me = await response.json().catch(() => null);
  if (!me?.uid) return null;
  return { uid: String(me.uid), username: String(me.username || "") };
}

export async function requirePiUser(req) {
  const user = await verifyPiUser(req);
  if (!user) throw Object.assign(new Error("login_with_pi_required"), { status: 401 });
  return user;
}

export async function fetchPiPayment(paymentId) {
  if (!process.env.PI_API_KEY) {
    throw Object.assign(new Error("pi_not_configured"), { status: 500 });
  }
  const response = await fetch(`${PI_API}/payments/${encodeURIComponent(paymentId)}`, {
    headers: { Authorization: `Key ${process.env.PI_API_KEY}` },
  });
  if (!response.ok) {
    throw Object.assign(new Error("pi_payment_not_found"), { status: 502 });
  }
  return response.json();
}

export async function piPaymentAction(paymentId, action, body) {
  const response = await fetch(
    `${PI_API}/payments/${encodeURIComponent(paymentId)}/${action}`,
    {
      method: "POST",
      headers: {
        Authorization: `Key ${process.env.PI_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
    }
  );
  if (!response.ok) {
    throw Object.assign(new Error(`pi_${action}_failed`), { status: 502 });
  }
  return response.json().catch(() => ({}));
}

const ADMIN_COOKIE = "kh_admin";

function adminTokenFromRequest(req) {
  const cookie = String(req.headers.cookie || "");
  for (const part of cookie.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === ADMIN_COOKIE) return rest.join("=");
  }
  return null;
}

export async function issueAdminSession(res) {
  const sql = getSql();
  const token = crypto.randomBytes(32).toString("base64url");
  await sql`
    insert into admin_sessions (token_hash, expires_at)
    values (${sha256(token)}, now() + interval '4 hours')`;
  res.setHeader(
    "Set-Cookie",
    `${ADMIN_COOKIE}=${token}; HttpOnly; Secure; SameSite=None; Partitioned; Path=/api; Max-Age=14400`
  );
}

export async function isAdmin(req) {
  const token = adminTokenFromRequest(req);
  if (!token) return false;
  const sql = getSql();
  const rows = await sql`
    select 1 from admin_sessions
    where token_hash = ${sha256(token)} and expires_at > now()`;
  return rows.length > 0;
}

export async function requireAdmin(req) {
  if (!(await isAdmin(req))) {
    throw Object.assign(new Error("admin_required"), { status: 401 });
  }
}

export async function revokeAdminSession(req, res) {
  const token = adminTokenFromRequest(req);
  if (token) {
    const sql = getSql();
    await sql`delete from admin_sessions where token_hash = ${sha256(token)}`;
  }
  res.setHeader(
    "Set-Cookie",
    `${ADMIN_COOKIE}=; HttpOnly; Secure; SameSite=None; Partitioned; Path=/api; Max-Age=0`
  );
}

export async function audit(orderId, actor, action, detail = {}) {
  try {
    const sql = getSql();
    await sql`
      insert into audit_log (order_id, actor, action, detail)
      values (${orderId}, ${actor}, ${action}, ${JSON.stringify(detail)}::jsonb)`;
  } catch (error) {
    console.error("audit_log_failed", error);
  }
}

export function mapOrder(row) {
  if (!row) return null;
  return {
    orderId: row.public_id,
    username: row.pi_username,
    serviceName: row.service_name,
    area: row.area,
    customerName: row.customer_name,
    phone: row.phone,
    details: row.details,
    status: row.status,
    totalPi: row.total_pi === null ? null : Number(row.total_pi),
    halfPi: row.half_pi === null ? null : Number(row.half_pi),
    balancePi: row.total_pi === null ? null : balanceOf(Number(row.total_pi)),
    cashAmountDzd: row.cash_amount_dzd === null ? null : Number(row.cash_amount_dzd),
    quoteNotes: row.quote_notes,
    txid: row.txid,
    rating: row.rating,
    createdAt: row.created_at,
    quotedAt: row.quoted_at,
    paidAt: row.paid_at,
    completedAt: row.completed_at,
  };
}
