import test from "node:test";
import assert from "node:assert/strict";
import {
  SERVICES,
  amountsEqual,
  assertPaymentMatchesOrder,
  halfOf,
  balanceOf,
  isValidPhone,
  newPublicId,
  verifyPasscode,
} from "../lib/pure.js";

const order = { pi_uid: "u1", public_id: "KH-TEST123", total_pi: "1.2100000", half_pi: "0.6050000" };
const payment = {
  direction: "user_to_app",
  network: "Pi Testnet",
  user_uid: "u1",
  amount: 0.605,
  to_address: "GAPPWALLET",
  metadata: { orderId: "KH-TEST123" },
};

test("amount comparison is exact at 1e-7 Pi", () => {
  assert.equal(amountsEqual(0.6, "0.6000000"), true);
  assert.equal(amountsEqual(0.5999, 0.6), false);
  assert.equal(halfOf(1.21), 0.605);
  assert.equal(balanceOf(1.21), 0.605);
  assert.equal(halfOf(0.0000003) + balanceOf(0.0000003), 0.0000003);
});

test("valid payment matches order", () => {
  assert.equal(
    assertPaymentMatchesOrder(payment, order, { sandbox: true, appWallet: "GAPPWALLET" }),
    true
  );
});

test("balance payment matches order", () => {
  const balance = { ...payment, metadata: { orderId: "KH-TEST123", stage: "balance" } };
  assert.equal(assertPaymentMatchesOrder(balance, order, { sandbox: true, appWallet: "GAPPWALLET" }), true);
  assert.throws(() => assertPaymentMatchesOrder({ ...balance, amount: 0.6 }, order, { sandbox: true, appWallet: "GAPPWALLET" }), /payment_mismatch/);
});

test("payment mismatch cases are rejected", () => {
  const cases = [
    { ...payment, amount: 0.01 },
    { ...payment, user_uid: "someone-else" },
    { ...payment, metadata: { orderId: "KH-OTHER" } },
    { ...payment, network: "Pi Network" },
    { ...payment, direction: "app_to_user" },
    { ...payment, to_address: "GATTACKER" },
  ];
  for (const bad of cases) {
    assert.throws(
      () => assertPaymentMatchesOrder(bad, order, { sandbox: true, appWallet: "GAPPWALLET" }),
      /payment_mismatch/
    );
  }
});

test("passcode verification", () => {
  assert.equal(verifyPasscode("correct horse battery", "correct horse battery"), true);
  assert.equal(verifyPasscode("wrong", "correct horse battery"), false);
  assert.equal(verifyPasscode("", "correct horse battery"), false);
  assert.equal(verifyPasscode("x", ""), false);
});

test("public ids are unguessable-looking and unique", () => {
  const ids = new Set(Array.from({ length: 1000 }, () => newPublicId()));
  assert.equal(ids.size, 1000);
  for (const id of ids) assert.match(id, /^KH-[A-Z0-9]{12}$/);
});

test("expanded service catalog", () => {
  assert.equal(SERVICES.length, 14);
  for (const service of ["نجارة", "بناء وترميم", "كاميرات مراقبة", "دهان", "حدادة"]) {
    assert.ok(SERVICES.includes(service), service);
  }
  assert.equal(new Set(SERVICES).size, SERVICES.length);
});

test("phone validation", () => {
  assert.equal(isValidPhone("0554727516"), true);
  assert.equal(isValidPhone("+213 554 72 75 16"), true);
  assert.equal(isValidPhone("abc"), false);
  assert.equal(isValidPhone("123"), false);
});
