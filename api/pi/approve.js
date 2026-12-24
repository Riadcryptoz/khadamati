import { approvePayment } from "../../lib/payments.js";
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
    await checkRateLimit("pi_approve", user.uid, 30, 60 * 60);
    const { paymentId, orderId } = req.body || {};
    if (!paymentId || !orderId) return res.status(400).json({ error: "bad_request" });
    const result = await approvePayment(user, String(paymentId), String(orderId));
    return res.status(200).json(result);
  } catch (error) {
    return sendError(res, error);
  }
}
