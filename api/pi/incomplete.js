import { recoverIncompletePayment } from "../../lib/payments.js";
import {
  assertSameOrigin,
  checkRateLimit,
  clientIp,
  sendError,
} from "../../lib/server.js";

// No user token is required here: this endpoint is called from the
// onIncompletePaymentFound callback during Pi.authenticate, before any
// access token exists. Authorization rests on the payment itself: the
// server fetches it from Pi with the Server API Key, which only returns
// payments belonging to this app, and completes or cancels it there.
export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "method_not_allowed" });
  try {
    assertSameOrigin(req);
    const { paymentId } = req.body || {};
    if (!paymentId) return res.status(400).json({ error: "bad_request" });
    await checkRateLimit("pi_incomplete", `${clientIp(req)}:${String(paymentId)}`, 30, 60 * 60);
    const result = await recoverIncompletePayment(String(paymentId));
    return res.status(200).json(result);
  } catch (error) {
    return sendError(res, error);
  }
}
