CREATE TYPE "public"."asset_kind" AS ENUM('stock', 'fund', 'property', 'vehicle', 'gold', 'business_equity', 'other');--> statement-breakpoint
CREATE TYPE "public"."asset_trade_kind" AS ENUM('buy', 'sell', 'dividend');--> statement-breakpoint
CREATE TABLE "asset_trades" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"kind" "asset_trade_kind" NOT NULL,
	"occurred_on" date NOT NULL,
	"units" numeric(20, 6),
	"amount_minor" bigint NOT NULL,
	"fees_minor" bigint DEFAULT 0 NOT NULL,
	"cost_minor" bigint,
	"realized_minor" bigint,
	"transaction_id" uuid NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_trades_amounts" CHECK ("asset_trades"."amount_minor" >= 0 and "asset_trades"."fees_minor" >= 0)
);
--> statement-breakpoint
CREATE TABLE "asset_valuations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"asset_id" uuid NOT NULL,
	"valued_on" date NOT NULL,
	"unit_price_minor" bigint,
	"value_minor" bigint,
	"source" text DEFAULT 'manual' NOT NULL,
	"note" text,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_valuations_asset_day_key" UNIQUE("asset_id","valued_on"),
	CONSTRAINT "asset_valuations_one" CHECK (("asset_valuations"."unit_price_minor" is null) <> ("asset_valuations"."value_minor" is null)),
	CONSTRAINT "asset_valuations_positive" CHECK (coalesce("asset_valuations"."unit_price_minor", "asset_valuations"."value_minor") >= 0)
);
--> statement-breakpoint
CREATE TABLE "assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"kind" "asset_kind" NOT NULL,
	"name" text NOT NULL,
	"symbol" text,
	"currency" text NOT NULL,
	"ledger_account_id" uuid NOT NULL,
	"investment_account_id" uuid,
	"linked_loan_id" uuid,
	"weight_grams" numeric(14, 3),
	"purity" numeric(5, 4),
	"ownership_bp" integer,
	"notes" text,
	"archived_at" timestamp with time zone,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assets_gold" CHECK ("assets"."kind" <> 'gold' or ("assets"."weight_grams" > 0 and "assets"."purity" > 0 and "assets"."purity" <= 1)),
	CONSTRAINT "assets_ownership" CHECK ("assets"."ownership_bp" is null or "assets"."ownership_bp" between 1 and 10000)
);
--> statement-breakpoint
ALTER TABLE "asset_trades" ADD CONSTRAINT "asset_trades_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_trades" ADD CONSTRAINT "asset_trades_transaction_id_transactions_id_fk" FOREIGN KEY ("transaction_id") REFERENCES "public"."transactions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_trades" ADD CONSTRAINT "asset_trades_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_valuations" ADD CONSTRAINT "asset_valuations_asset_id_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_valuations" ADD CONSTRAINT "asset_valuations_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_ledger_account_id_ledger_accounts_id_fk" FOREIGN KEY ("ledger_account_id") REFERENCES "public"."ledger_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_linked_loan_id_loans_id_fk" FOREIGN KEY ("linked_loan_id") REFERENCES "public"."loans"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assets" ADD CONSTRAINT "assets_investment_account_fk" FOREIGN KEY ("investment_account_id","tenant_id") REFERENCES "public"."financial_accounts"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "asset_trades_asset_idx" ON "asset_trades" USING btree ("asset_id");--> statement-breakpoint
CREATE INDEX "assets_tenant_idx" ON "assets" USING btree ("tenant_id");