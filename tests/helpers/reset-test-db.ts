import { rm } from "node:fs/promises";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

/** Drops and recreates the test database, then applies all migrations. */
export async function resetTestDatabase(url: string, outboxDir: string) {
  const target = new URL(url);
  const dbName = target.pathname.slice(1);
  if (!/^tharaa_test[a-z0-9_]*$/.test(dbName)) {
    throw new Error(`Refusing to reset non-test database "${dbName}"`);
  }
  const admin = new URL(url);
  admin.pathname = "/postgres";
  const adminSql = postgres(admin.toString(), { max: 1, onnotice: () => {} });
  try {
    await adminSql.unsafe(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`);
    await adminSql.unsafe(`CREATE DATABASE "${dbName}"`);
  } finally {
    await adminSql.end();
  }
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await migrate(drizzle(sql), { migrationsFolder: "./drizzle" });
  } finally {
    await sql.end();
  }
  await rm(outboxDir, { recursive: true, force: true });
}
