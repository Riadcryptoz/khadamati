import { isSandbox } from "../lib/server.js";

export default function handler(req, res) {
  if (req.method !== "GET") return res.status(405).json({ error: "method_not_allowed" });
  res.setHeader("Cache-Control", "no-store");
  return res.status(200).json({
    piSandbox: isSandbox(),
    whatsappNumber: process.env.WHATSAPP_NUMBER || "213554727516",
  });
}
