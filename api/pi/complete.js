import { completePayment } from "../../lib/payments.js";
import {
  assertSameOrigin,
  checkRateLimit,
  requirePiUser,
  sendError,
} from "../../lib/server.js";

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "method_not_allowed" });
  try {
    assertSameOrigin(req);
    const user = await requirePiUser(req);
    await checkRateLimit("pi_complete", user.uid, 30, 60 * 60);
    const { paymentId } = req.body || {};
    if (!paymentId) return res.status(400).json({ error: "bad_request" });
    // txid/orderId from the browser are deliberately ignored; Pi is the source of truth.
    const result = await completePayment(user, String(paymentId));
    return res.status(200).json(result);
  } catch (error) {
    return sendError(res, error);
  }
}
