import { getSql, sendError } from "../lib/server.js";

export default async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).json({ error: "method_not_allowed" });
  try {
    const sql = getSql();
    const rows = await sql`
      select count(*)::int as count, coalesce(avg(rating), 0)::float as average
      from orders
      where status = 'COMPLETED' and rating is not null`;
    return res.status(200).json({
      ratingCount: rows[0].count,
      ratingAverage: rows[0].count ? Number(rows[0].average.toFixed(1)) : null,
    });
  } catch (error) {
    return sendError(res, error);
  }
}
