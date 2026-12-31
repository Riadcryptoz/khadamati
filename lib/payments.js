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

const STAGES = { deposit: { waiting: "WAITING_PI_PAYMENT", done: "DEPOSIT_PAID" }, balance: { waiting: "WAITING_BALANCE_PI_PAYMENT", done: "COMPLETED" } };
function stageOf(payment) { return payment.metadata?.stage === "balance" ? "balance" : "deposit"; }

export async function approvePayment(user, paymentId, orderId) {
  const sql = getSql();
  const order = await loadOwnedOrder(orderId, user);
  if (!["WAITING_PI_PAYMENT", "WAITING_BALANCE_PI_PAYMENT"].includes(order.status)) {
    throw Object.assign(new Error("invalid_state"), { status: 409 });
  }

  const payment = await fetchPiPayment(paymentId);
  assertPaymentMatchesOrder(payment, order, paymentOptions());
  if (payment.status?.cancelled || payment.status?.user_cancelled) {
    throw Object.assign(new Error("payment_cancelled"), { status: 409 });
  }

  const stage = stageOf(payment); if (order.status !== STAGES[stage].waiting) { throw Object.assign(new Error("invalid_state"), { status: 409 }); }
  // Atomic claim: this payment belongs to this order only (UNIQUE payment_id/balance_payment_id).
  let claimed = await sql`
    update orders
    set payment_id = case when ${stage} = 'deposit' then ${paymentId} else payment_id end, balance_payment_id = case when ${stage} = 'balance' then ${paymentId} else balance_payment_id end, version = version + 1, updated_at = now()
    where public_id = ${orderId}
      and status = ${STAGES[stage].waiting}
      and ((case when ${stage} = 'deposit' then payment_id else balance_payment_id end) is null or (case when ${stage} = 'deposit' then payment_id else balance_payment_id end) = ${paymentId})
    returning *`;
  if (!claimed.length) {
    // Stale-claim replacement: an abandoned earlier payment (no blockchain
    // transaction, or unknown at Pi) must not block a fresh payment forever.
    const oldPaymentId = stage === "deposit" ? order.payment_id : order.balance_payment_id;
    let replaceable = false;
    if (oldPaymentId && String(oldPaymentId) !== String(paymentId)) {
      try {
        const oldPayment = await fetchPiPayment(oldPaymentId);
        replaceable = !oldPayment?.transaction?.txid;
      } catch (error) {
        replaceable = error?.message === "pi_payment_not_found";
      }
    }
    if (replaceable) {
      claimed = await sql`
        update orders
        set payment_id = case when ${stage} = 'deposit' then ${paymentId} else payment_id end, balance_payment_id = case when ${stage} = 'balance' then ${paymentId} else balance_payment_id end, version = version + 1, updated_at = now()
        where id = ${order.id}
          and status = ${STAGES[stage].waiting}
          and (case when ${stage} = 'deposit' then payment_id else balance_payment_id end) = ${oldPaymentId}
        returning *`;
    }
    if (!claimed.length) {
      throw Object.assign(new Error("payment_already_claimed"), { status: 409 });
    }
  }

  if (!payment.status?.developer_approved) {
    await piPaymentAction(paymentId, "approve");
  }
  await audit(orderId, user.uid, "PAYMENT_APPROVED", { paymentId, stage });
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
  if ((stageOf(payment) === "deposit" && ["DEPOSIT_PAID", "HALF_PI_PAID_PENDING_CASH", "WAITING_BALANCE_PI_PAYMENT", "COMPLETED"].includes(order.status) && order.payment_id === paymentId) || (stageOf(payment) === "balance" && order.status === "COMPLETED" && order.balance_payment_id === paymentId)) {
    return { ok: true, alreadyCompleted: true, order: mapOrder(order) };
  }
  if (!["WAITING_PI_PAYMENT", "WAITING_BALANCE_PI_PAYMENT"].includes(order.status)) {
    throw Object.assign(new Error("invalid_state"), { status: 409 });
  }

  const txid = payment.transaction?.txid;
  if (!txid || payment.status?.cancelled || payment.status?.user_cancelled) {
    throw Object.assign(new Error("no_transaction"), { status: 409 });
  }

  const stage = stageOf(payment); if (order.status !== STAGES[stage].waiting) { throw Object.assign(new Error("invalid_state"), { status: 409 }); }
  // Claim if recovery arrives before approve recorded the payment.
  const claimed = await sql`
    update orders
    set payment_id = case when ${stage} = 'deposit' then ${paymentId} else payment_id end, balance_payment_id = case when ${stage} = 'balance' then ${paymentId} else balance_payment_id end, version = version + 1, updated_at = now()
    where public_id = ${orderId}
      and status = ${STAGES[stage].waiting}
      and ((case when ${stage} = 'deposit' then payment_id else balance_payment_id end) is null or (case when ${stage} = 'deposit' then payment_id else balance_payment_id end) = ${paymentId})
    returning *`;
  if (!claimed.length) {
    throw Object.assign(new Error("payment_already_claimed"), { status: 409 });
  }

  if (!payment.status?.developer_completed) {
    await piPaymentAction(paymentId, "complete", { txid });
  }

  const rows = await sql`
    update orders
    set txid = case when ${stage} = 'deposit' then ${txid} else txid end, balance_txid = case when ${stage} = 'balance' then ${txid} else balance_txid end,
        status = ${STAGES[stage].done},
        paid_at = case when ${stage} = 'deposit' then now() else paid_at end, balance_paid_at = case when ${stage} = 'balance' then now() else balance_paid_at end, completed_at = case when ${stage} = 'balance' then now() else completed_at end,
        version = version + 1,
        updated_at = now()
    where public_id = ${orderId}
      and status = ${STAGES[stage].waiting}
      and (case when ${stage} = 'deposit' then payment_id else balance_payment_id end) = ${paymentId}
    returning *`;
  if (!rows.length) {
    throw Object.assign(new Error("state_changed"), { status: 409 });
  }
  await audit(orderId, user.uid, stage === "balance" ? "BALANCE_PI_PAID" : "DEPOSIT_PI_PAID", { paymentId, txid, stage });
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
    set payment_id = case when payment_id = ${paymentId} then null else payment_id end, balance_payment_id = case when balance_payment_id = ${paymentId} then null else balance_payment_id end, version = version + 1, updated_at = now()
    where (payment_id = ${paymentId} and status = 'WAITING_PI_PAYMENT') or (balance_payment_id = ${paymentId} and status = 'WAITING_BALANCE_PI_PAYMENT')`;
  await audit(payment.metadata?.orderId || null, user.uid, "PAYMENT_CANCELLED", { paymentId });
  return { ok: true, action: "cancelled" };
}
