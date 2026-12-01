/**
 * Applies versioned SQL migrations from ./drizzle in order, inside a
 * transaction per migration, recording them in drizzle.__drizzle_migrations.
 * Usage: pnpm db:migrate   (reads DATABASE_URL from .env or the environment)
 */
import "dotenv/config";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is required");
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await migrate(drizzle(sql), { migrationsFolder: "./drizzle" });
    const rows = await sql`select count(*)::int as n from drizzle.__drizzle_migrations`;
    console.log(`Migrations up to date (${rows[0].n} applied).`);
  } finally {
    await sql.end();
  }
}

main().catch((err) => {
  console.error("Migration failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
