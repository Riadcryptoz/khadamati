import {
  SERVICES,
  clean,
  halfOf,
  isValidPhone,
  newPublicId,
  verifyPasscode,
} from "../../lib/pure.js";
import {
  assertSameOrigin,
  audit,
  checkRateLimit,
  clientIp,
  getSql,
  isAdmin,
  issueAdminSession,
  mapOrder,
  requireAdmin,
  requirePiUser,
  revokeAdminSession,
  sendError,
  verifyPiUser,
} from "../../lib/server.js";

export default async function handler(req, res) {
  try {
    const sql = getSql();

    if (req.method === "GET") {
      if (await isAdmin(req)) {
        const rows = await sql`
          select * from orders order by created_at desc limit 200`;
        return res.status(200).json({ role: "admin", orders: rows.map(mapOrder) });
      }
      const user = await verifyPiUser(req);
      if (!user) return res.status(401).json({ error: "login_with_pi_required" });
      const rows = await sql`
        select * from orders
        where pi_uid = ${user.uid}
        order by created_at desc
        limit 100`;
      return res.status(200).json({ role: "user", user, orders: rows.map(mapOrder) });
    }

    if (req.method !== "POST" && req.method !== "PATCH") {
      return res.status(405).json({ error: "method_not_allowed" });
    }
    assertSameOrigin(req);
    const body = req.body && typeof req.body === "object" ? req.body : {};

    if (req.method === "POST" && body.action === "VERIFY_ADMIN") {
      await checkRateLimit("admin_verify", clientIp(req), 5, 15 * 60);
      if (!verifyPasscode(body.passcode, process.env.ADMIN_PASSCODE)) {
        return res.status(401).json({ error: "invalid_passcode" });
      }
      await issueAdminSession(res);
      return res.status(200).json({ ok: true, role: "admin" });
    }

    if (req.method === "POST" && body.action === "LOGOUT_ADMIN") {
      await revokeAdminSession(req, res);
      return res.status(200).json({ ok: true });
    }

    if (req.method === "POST") {
      const user = await requirePiUser(req);
      await checkRateLimit("order_create_user", user.uid, 10, 60 * 60);
      await checkRateLimit("order_create_ip", clientIp(req), 20, 60 * 60);

      const serviceName = clean(body.serviceName, 60);
      const area = clean(body.area, 120);
      const customerName = clean(body.customerName, 100);
      const phone = clean(body.phone, 30);
      const details = clean(body.details, 500);
      const idempotencyKey = clean(body.idempotencyKey, 80);

      if (
        !SERVICES.includes(serviceName) ||
        !area ||
        !customerName ||
        !isValidPhone(phone) ||
        idempotencyKey.length < 16
      ) {
        return res.status(400).json({ error: "invalid_input" });
      }

      const rows = await sql`
        insert into orders (
          public_id, pi_uid, pi_username, service_name, area,
          customer_name, phone, details, idempotency_key
        ) values (
          ${newPublicId()}, ${user.uid}, ${user.username}, ${serviceName}, ${area},
          ${customerName}, ${phone}, ${details}, ${idempotencyKey}
        )
        on conflict (idempotency_key) do update
          set idempotency_key = excluded.idempotency_key
        returning *`;
      const order = rows[0];
      if (String(order.pi_uid) !== String(user.uid)) {
        return res.status(409).json({ error: "idempotency_conflict" });
      }
      await audit(order.public_id, user.uid, "ORDER_CREATED", { serviceName });
      return res.status(201).json({ ok: true, order: mapOrder(order) });
    }

    // PATCH actions
    const orderId = clean(body.orderId, 40);
    if (!orderId) return res.status(400).json({ error: "invalid_input" });

    if (body.action === "SET_QUOTE") {
      await requireAdmin(req);
      const totalPi = Number(body.totalPi);
      const cashAmountDzd = Number(body.cashAmountDzd);
      if (
        !Number.isFinite(totalPi) ||
        totalPi < 0.02 ||
        totalPi > 10000 ||
        !Number.isFinite(cashAmountDzd) ||
        cashAmountDzd < 0 ||
        cashAmountDzd > 100000000
      ) {
        return res.status(400).json({ error: "invalid_quote" });
      }
      const rows = await sql`
        update orders
        set total_pi = ${totalPi},
            half_pi = ${halfOf(totalPi)},
            cash_amount_dzd = ${cashAmountDzd},
            quote_notes = ${clean(body.quoteNotes, 300)},
            status = 'WAITING_PI_PAYMENT',
            quoted_at = now(),
            version = version + 1,
            updated_at = now()
        where public_id = ${orderId}
          and payment_id is null
          and status in ('WAITING_QUOTE', 'WAITING_PI_PAYMENT')
        returning *`;
      if (!rows.length) return res.status(409).json({ error: "invalid_state" });
      await audit(orderId, "admin", "QUOTE_SET", { totalPi, cashAmountDzd });
      return res.status(200).json({ ok: true, order: mapOrder(rows[0]) });
    }

    if (body.action === "CONFIRM_CASH") {
      await requireAdmin(req);
      const rows = await sql`
        update orders
        set status = 'COMPLETED',
            completed_at = now(),
            version = version + 1,
            updated_at = now()
        where public_id = ${orderId}
          and status = 'HALF_PI_PAID_PENDING_CASH'
        returning *`;
      if (!rows.length) return res.status(409).json({ error: "invalid_state" });
      await audit(orderId, "admin", "CASH_CONFIRMED", {});
      return res.status(200).json({ ok: true, order: mapOrder(rows[0]) });
    }

    if (body.action === "RATE_ORDER") {
      const user = await requirePiUser(req);
      const rating = Number(body.rating);
      if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
        return res.status(400).json({ error: "invalid_rating" });
      }
      const rows = await sql`
        update orders
        set rating = ${rating}, version = version + 1, updated_at = now()
        where public_id = ${orderId}
          and pi_uid = ${user.uid}
          and status = 'COMPLETED'
          and rating is null
        returning *`;
      if (!rows.length) return res.status(409).json({ error: "cannot_rate" });
      await audit(orderId, user.uid, "ORDER_RATED", { rating });
      return res.status(200).json({ ok: true, order: mapOrder(rows[0]) });
    }

    if (body.action === "CANCEL_ORDER") {
      const user = await requirePiUser(req);
      const rows = await sql`
        update orders
        set status = 'CANCELLED', version = version + 1, updated_at = now()
        where public_id = ${orderId}
          and pi_uid = ${user.uid}
          and payment_id is null
          and status in ('WAITING_QUOTE', 'WAITING_PI_PAYMENT')
        returning *`;
      if (!rows.length) return res.status(409).json({ error: "invalid_state" });
      await audit(orderId, user.uid, "ORDER_CANCELLED", {});
      return res.status(200).json({ ok: true, order: mapOrder(rows[0]) });
    }

    return res.status(400).json({ error: "unsupported_action" });
  } catch (error) {
    return sendError(res, error);
  }
}
