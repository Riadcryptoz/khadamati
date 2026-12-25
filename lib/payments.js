import { assertPaymentMatchesOrder } from "./pure.js";
import {
  audit,
  fetchPiPayment,
  getSql,
  isSandbox,
  mapOrder,
  piPaymentAction,
} from "./server.js";

function paymentOptions() {
  return {
    sandbox: isSandbox(),
    appWallet: process.env.PI_APP_WALLET_ADDRESS || "",
    networkName: process.env.PI_NETWORK_NAME || undefined,
  };
}

async function loadOwnedOrder(orderId, user) {
  const sql = getSql();
  const rows = await sql`select * from orders where public_id = ${orderId}`;
  const order = rows[0];
  if (!order || String(order.pi_uid) !== String(user.uid)) {
    throw Object.assign(new Error("order_not_found"), { status: 404 });
  }
  return order;
}

export async function approvePayment(user, paymentId, orderId) {
  const sql = getSql();
  const order = await loadOwnedOrder(orderId, user);
  if (order.status !== "WAITING_PI_PAYMENT") {
    throw Object.assign(new Error("invalid_state"), { status: 409 });
  }

  const payment = await fetchPiPayment(paymentId);
  assertPaymentMatchesOrder(payment, order, paymentOptions());
  if (payment.status?.cancelled || payment.status?.user_cancelled) {
    throw Object.assign(new Error("payment_cancelled"), { status: 409 });
  }

  // Atomic claim: this payment belongs to this order only (UNIQUE payment_id).
  const claimed = await sql`
    update orders
    set payment_id = ${paymentId}, version = version + 1, updated_at = now()
    where public_id = ${orderId}
      and status = 'WAITING_PI_PAYMENT'
      and (payment_id is null or payment_id = ${paymentId})
    returning *`;
  if (!claimed.length) {
    throw Object.assign(new Error("payment_already_claimed"), { status: 409 });
  }

  if (!payment.status?.developer_approved) {
    await piPaymentAction(paymentId, "approve");
  }
  await audit(orderId, user.uid, "PAYMENT_APPROVED", { paymentId });
  return { ok: true, order: mapOrder(claimed[0]) };
}

export async function completePayment(user, paymentId) {
  const sql = getSql();
  const payment = await fetchPiPayment(paymentId);
  const orderId = payment.metadata?.orderId;
  if (!orderId) {
    throw Object.assign(new Error("payment_mismatch"), { status: 409 });
  }

  const order = await loadOwnedOrder(orderId, user);
  assertPaymentMatchesOrder(payment, order, paymentOptions());

  // Idempotent retry of the same completed payment.
  if (order.status === "HALF_PI_PAID_PENDING_CASH" && order.payment_id === paymentId) {
    return { ok: true, alreadyCompleted: true, order: mapOrder(order) };
  }
  if (order.status !== "WAITING_PI_PAYMENT") {
    throw Object.assign(new Error("invalid_state"), { status: 409 });
  }

  const txid = payment.transaction?.txid;
  if (!txid || payment.status?.cancelled || payment.status?.user_cancelled) {
    throw Object.assign(new Error("no_transaction"), { status: 409 });
  }

  // Claim if recovery arrives before approve recorded the payment.
  const claimed = await sql`
    update orders
    set payment_id = ${paymentId}, version = version + 1, updated_at = now()
    where public_id = ${orderId}
      and status = 'WAITING_PI_PAYMENT'
      and (payment_id is null or payment_id = ${paymentId})
    returning *`;
  if (!claimed.length) {
    throw Object.assign(new Error("payment_already_claimed"), { status: 409 });
  }

  if (!payment.status?.developer_completed) {
    await piPaymentAction(paymentId, "complete", { txid });
  }

  const rows = await sql`
    update orders
    set txid = ${txid},
        status = 'HALF_PI_PAID_PENDING_CASH',
        paid_at = now(),
        version = version + 1,
        updated_at = now()
    where public_id = ${orderId}
      and status = 'WAITING_PI_PAYMENT'
      and payment_id = ${paymentId}
    returning *`;
  if (!rows.length) {
    throw Object.assign(new Error("state_changed"), { status: 409 });
  }
  await audit(orderId, user.uid, "HALF_PI_PAID", { paymentId, txid });
  return { ok: true, order: mapOrder(rows[0]) };
}

export async function recoverIncompletePayment(paymentId) {
  const sql = getSql();
  // Fetching the payment with the Server API Key proves it belongs to
  // this app; no user token exists yet when this runs during login.
  const payment = await fetchPiPayment(paymentId);
  const user = { uid: String(payment.user_uid || "") };

  if (payment.transaction?.txid) {
    try {
      return await completePayment(user, paymentId);
    } catch (error) {
      if (!payment.status?.developer_completed) {
        await piPaymentAction(paymentId, "complete", { txid: payment.transaction.txid });
      }
      return { ok: true, action: "completed_on_pi_only", localError: error.message };
    }
  }

  if (!payment.status?.cancelled && !payment.status?.user_cancelled) {
    await piPaymentAction(paymentId, "cancel");
  }

  await sql`
    update orders
    set payment_id = null, version = version + 1, updated_at = now()
    where payment_id = ${paymentId} and status = 'WAITING_PI_PAYMENT'`;
  await audit(payment.metadata?.orderId || null, user.uid, "PAYMENT_CANCELLED", { paymentId });
  return { ok: true, action: "cancelled" };
}
