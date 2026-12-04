import "server-only";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { getEnv } from "../env";
import * as schema from "./schema";

export type Database = PostgresJsDatabase<typeof schema>;
/** A Drizzle transaction handle or the root database. */
export type DbExecutor = Pick<Database, "select" | "insert" | "update" | "delete" | "execute" | "query">;

const globalForDb = globalThis as unknown as { __tharaaSql?: postgres.Sql; __tharaaDb?: Database };

function create(): Database {
  const env = getEnv();
  const sql =
    globalForDb.__tharaaSql ??
    postgres(env.DATABASE_URL, {
      max: env.DB_POOL_MAX,
      // Return BIGINT as JS bigint so money never passes through a float.
      types: { bigint: postgres.BigInt },
      connection: { application_name: "tharaa", TimeZone: "UTC" },
    });
  if (env.APP_ENV !== "production") globalForDb.__tharaaSql = sql;
  return drizzle(sql, { schema });
}

export function getDb(): Database {
  if (!globalForDb.__tharaaDb) globalForDb.__tharaaDb = create();
  return globalForDb.__tharaaDb;
}

export async function closeDb(): Promise<void> {
  await globalForDb.__tharaaSql?.end({ timeout: 5 });
  globalForDb.__tharaaSql = undefined;
  globalForDb.__tharaaDb = undefined;
}
