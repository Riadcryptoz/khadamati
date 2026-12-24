import { readFile } from "node:fs/promises";
import { neon } from "@neondatabase/serverless";

if (!process.env.DATABASE_URL) {
  console.error("DATABASE_URL is missing. Set it first, e.g. DATABASE_URL=postgres://... npm run migrate");
  process.exit(1);
}

const sql = neon(process.env.DATABASE_URL);
const schema = await readFile(new URL("../db/schema.sql", import.meta.url), "utf8");

// The Neon HTTP driver runs one statement at a time; split on statement ends.
// The schema file contains no semicolons inside string literals.
const statements = schema
  .split(/;\s*\n/)
  .map((statement) => statement.trim())
  .filter((statement) => statement.replace(/^--.*$/gm, "").trim().length > 0);

for (const statement of statements) {
  await sql.query(statement);
}
console.log(`Migration complete (${statements.length} statements).`);
