import { sql } from "drizzle-orm";
import { boolean, char, check, pgTable, smallint, text, timestamp } from "drizzle-orm/pg-core";

/** ISO 4217 currencies with their minor-unit exponent (AED=2, KWD/BHD/OMR=3). */
export const currencies = pgTable(
  "currencies",
  {
    code: char("code", { length: 3 }).primaryKey(),
    numericCode: char("numeric_code", { length: 3 }),
    minorUnit: smallint("minor_unit").notNull(),
    nameEn: text("name_en").notNull(),
    nameAr: text("name_ar").notNull(),
    symbol: text("symbol"),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("currencies_code_format", sql`${t.code} ~ '^[A-Z]{3}$'`),
    check("currencies_minor_unit_range", sql`${t.minorUnit} between 0 and 4`),
  ],
);
