CREATE TABLE "group_fx_rates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"from_currency" char(3) NOT NULL,
	"to_currency" char(3) NOT NULL,
	"rate" numeric(28, 12) NOT NULL,
	"as_of" date NOT NULL,
	"source" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "group_fx_rates_key" UNIQUE("user_id","from_currency","to_currency","as_of"),
	CONSTRAINT "group_fx_rates_positive" CHECK ("group_fx_rates"."rate" > 0),
	CONSTRAINT "group_fx_rates_pair" CHECK ("group_fx_rates"."from_currency" <> "group_fx_rates"."to_currency")
);
--> statement-breakpoint
CREATE TABLE "group_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"kind" text NOT NULL,
	"a_tenant_id" uuid NOT NULL,
	"a_transaction_id" uuid NOT NULL,
	"b_tenant_id" uuid NOT NULL,
	"b_transaction_id" uuid NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "group_links_a_key" UNIQUE("user_id","a_transaction_id"),
	CONSTRAINT "group_links_b_key" UNIQUE("user_id","b_transaction_id"),
	CONSTRAINT "group_links_kind" CHECK ("group_links"."kind" in ('transfer', 'owner_contribution', 'owner_distribution', 'intercompany')),
	CONSTRAINT "group_links_two_workspaces" CHECK ("group_links"."a_tenant_id" <> "group_links"."b_tenant_id")
);
--> statement-breakpoint
CREATE TABLE "group_ownership" (
	"user_id" text NOT NULL,
	"tenant_id" uuid NOT NULL,
	"ownership_bp" integer NOT NULL,
	"stake_asset_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "group_ownership_user_id_tenant_id_pk" PRIMARY KEY("user_id","tenant_id"),
	CONSTRAINT "group_ownership_bp" CHECK ("group_ownership"."ownership_bp" between 1 and 10000)
);
--> statement-breakpoint
CREATE TABLE "group_settings" (
	"user_id" text PRIMARY KEY NOT NULL,
	"reporting_currency" char(3) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "group_fx_rates" ADD CONSTRAINT "group_fx_rates_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_fx_rates" ADD CONSTRAINT "group_fx_rates_from_currency_currencies_code_fk" FOREIGN KEY ("from_currency") REFERENCES "public"."currencies"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_fx_rates" ADD CONSTRAINT "group_fx_rates_to_currency_currencies_code_fk" FOREIGN KEY ("to_currency") REFERENCES "public"."currencies"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_links" ADD CONSTRAINT "group_links_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_links" ADD CONSTRAINT "group_links_a_transaction_id_transactions_id_fk" FOREIGN KEY ("a_transaction_id") REFERENCES "public"."transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_links" ADD CONSTRAINT "group_links_b_transaction_id_transactions_id_fk" FOREIGN KEY ("b_transaction_id") REFERENCES "public"."transactions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_ownership" ADD CONSTRAINT "group_ownership_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_ownership" ADD CONSTRAINT "group_ownership_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_ownership" ADD CONSTRAINT "group_ownership_stake_asset_id_assets_id_fk" FOREIGN KEY ("stake_asset_id") REFERENCES "public"."assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_settings" ADD CONSTRAINT "group_settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "group_settings" ADD CONSTRAINT "group_settings_reporting_currency_currencies_code_fk" FOREIGN KEY ("reporting_currency") REFERENCES "public"."currencies"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "group_links_user_idx" ON "group_links" USING btree ("user_id");