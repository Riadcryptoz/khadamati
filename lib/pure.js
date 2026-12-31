import crypto from "crypto";

export const SERVICES = [
  // صيانة عاجلة
  "سباكة",
  "كهرباء",
  "تكييف",
  "أجهزة كهربائية",
  // تشطيب
  "نجارة",
  "بناء وترميم",
  "بناء منزل في 90 يوم",
  "دهان",
  "ألمنيوم وزجاج",
  "حدادة",
  // منزل ذكي
  "كاميرات مراقبة",
  "إنترفون",
  "شبكات وإنترنت",
  // خدمات منزلية
  "تنظيف",
  "نقل وتركيب أثاث",
];

export function clean(value, maxLength) {
  return String(value ?? "").trim().slice(0, maxLength);
}

export function newPublicId() {
  return (
    "KH-" +
    crypto
      .randomBytes(9)
      .toString("base64url")
      .toUpperCase()
      .replace(/[-_]/g, "X")
  );
}

/** Pi amounts are compared as integer units of 1e-7 Pi to avoid float drift. */
export function toUnits(amount) {
  return Math.round(Number(amount) * 1e7);
}

export function amountsEqual(a, b) {
  return Number.isFinite(Number(a)) && Number.isFinite(Number(b)) && toUnits(a) === toUnits(b);
}

export function balanceOf(totalPi) { return Math.round((Number(totalPi) - halfOf(totalPi)) * 1e7) / 1e7; }
export function halfOf(totalPi) {
  return Math.round((Number(totalPi) / 2) * 1e7) / 1e7;
}

export function verifyPasscode(passcode, expected) {
  if (!expected || typeof passcode !== "string" || passcode.length === 0) return false;
  const hash = (value) => crypto.createHash("sha256").update(value, "utf8").digest();
  return crypto.timingSafeEqual(hash(passcode), hash(expected));
}

export function sha256(value) {
  return crypto.createHash("sha256").update(String(value), "utf8").digest("hex");
}

export function expectedPiNetwork(sandbox) {
  return sandbox ? "Pi Testnet" : "Pi Network";
}

/**
 * Verify a Pi Platform API payment object against the server-side order.
 * Nothing here trusts values supplied by the browser.
 */
export function assertPaymentMatchesOrder(payment, order, options = {}) {
  const sandbox = options.sandbox ?? true;
  const appWallet = options.appWallet || "";
  const networkName = options.networkName || expectedPiNetwork(sandbox);

  const ok = Boolean(
    payment &&
      order &&
      payment.direction === "user_to_app" &&
      payment.network === networkName &&
      String(payment.user_uid) === String(order.pi_uid) &&
      payment.metadata?.orderId === order.public_id && ["deposit", "balance", undefined].includes(payment.metadata?.stage) &&
      amountsEqual(payment.amount, payment.metadata?.stage === "balance" ? balanceOf(order.total_pi) : order.half_pi) &&
      (!appWallet || payment.to_address === appWallet)
  );

  if (!ok) {
    throw Object.assign(new Error("payment_mismatch"), { status: 409 });
  }
  return true;
}

export function isValidPhone(phone) {
  return /^[+0-9\s-]{8,20}$/.test(phone);
}
