const PI_REF_RATE_DZD = 3000;
const SERVICES_DZD = {
  "كهرباء": 1500,
  "سباكة": 1200,
  "تنظيف": 2000,
  "توصيل": 800,
  "CCTV": 8000,
  "دهان": 3000,
  "نجارة": 2500,
  "تكييف": 3500,
};

function expectedPiAmount(serviceName) {
  const dzd = SERVICES_DZD[serviceName];
  if (!dzd) return null;
  return Number((dzd / PI_REF_RATE_DZD).toFixed(2));
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const { paymentId } = req.body || {};
  const apiKey = process.env.PI_API_KEY;

  if (!paymentId || typeof paymentId !== "string") {
    return res.status(400).json({ error: "Missing paymentId" });
  }
  if (!apiKey) {
    return res.status(500).json({ error: "Server PI_API_KEY is not configured" });
  }

  const headers = {
    Authorization: `Key ${apiKey}`,
    "Content-Type": "application/json",
  };

  try {
    const getRes = await fetch(
      `https://api.minepi.com/v2/payments/${encodeURIComponent(paymentId)}`,
      { method: "GET", headers }
    );
    const payment = await getRes.json().catch(() => ({}));
    if (!getRes.ok) {
      return res.status(getRes.status).json({ error: "Cannot fetch payment", details: payment });
    }

    const serviceName = payment?.metadata?.service;
    const expectedAmount = expectedPiAmount(serviceName);
    if (expectedAmount === null || Number(payment.amount) !== expectedAmount) {
      return res.status(400).json({
        error: "Invalid service or tampered amount",
        expected: expectedAmount,
        received: payment.amount,
      });
    }

    const approveRes = await fetch(
      `https://api.minepi.com/v2/payments/${encodeURIComponent(paymentId)}/approve`,
      { method: "POST", headers }
    );
    const approveData = await approveRes.json().catch(() => ({}));
    return res.status(approveRes.status).json(approveData);
  } catch (_) {
    return res.status(500).json({ error: "Failed to approve payment" });
  }
}
