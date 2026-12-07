CREATE TYPE "public"."bnpl_charge_kind" AS ENUM('late_fee');--> statement-breakpoint
CREATE TABLE "bnpl_charges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"kind" "bnpl_charge_kind" NOT NULL,
	"installment_no" smallint,
	"charged_on" date NOT NULL,
	"amount_minor" bigint NOT NULL,
	"transaction_id" uuid NOT NULL,
	"note" text,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bnpl_charges_amount" CHECK ("bnpl_charges"."amount_minor" > 0)
);
--> statement-breakpoint
CREATE TABLE "bnpl_installments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"plan_id" uuid NOT NULL,
	"no" smallint NOT NULL,
	"due_date" date NOT NULL,
	"amount_minor" bigint NOT NULL,
	"fee_minor" bigint DEFAULT 0 NOT NULL,
	"payment_transaction_id" uuid,
	"paid_on" date,
	CONSTRAINT "bnpl_installments_plan_no_key" UNIQUE("plan_id","no"),
	CONSTRAINT "bnpl_installments_amounts" CHECK ("bnpl_installments"."amount_minor" > 0 and "bnpl_installments"."fee_minor" >= 0)
);
--> statement-breakpoint
CREATE TABLE "bnpl_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"merchant" text NOT NULL,
	"purchase_date" date NOT NULL,
	"price_minor" bigint NOT NULL,
	"down_payment_minor" bigint DEFAULT 0 NOT NULL,
	"currency" char(3) NOT NULL,
	"category_id" uuid NOT NULL,
	"cash_account_id" uuid,
	"ledger_account_id" uuid NOT NULL,
	"purchase_transaction_id" uuid,
	"settlement_transaction_id" uuid,
	"notes" text,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bnpl_plans_id_tenant_key" UNIQUE("id","tenant_id"),
	CONSTRAINT "bnpl_plans_amounts" CHECK ("bnpl_plans"."price_minor" > 0 and "bnpl_plans"."down_payment_minor" >= 0 and "bnpl_plans"."down_payment_minor" < "bnpl_plans"."price_minor"),
	CONSTRAINT "bnpl_plans_text_length" CHECK (char_length("bnpl_plans"."provider") between 1 and 80 and char_length("bnpl_plans"."merchant") between 1 and 120)
);
--> statement-breakpoint
ALTER TABLE "bnpl_charges" ADD CONSTRAINT "bnpl_charges_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bnpl_charges" ADD CONSTRAINT "bnpl_charges_plan_fk" FOREIGN KEY ("plan_id","tenant_id") REFERENCES "public"."bnpl_plans"("id","tenant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bnpl_charges" ADD CONSTRAINT "bnpl_charges_txn_fk" FOREIGN KEY ("transaction_id","tenant_id") REFERENCES "public"."transactions"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bnpl_installments" ADD CONSTRAINT "bnpl_installments_plan_fk" FOREIGN KEY ("plan_id","tenant_id") REFERENCES "public"."bnpl_plans"("id","tenant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bnpl_installments" ADD CONSTRAINT "bnpl_installments_payment_fk" FOREIGN KEY ("payment_transaction_id","tenant_id") REFERENCES "public"."transactions"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bnpl_plans" ADD CONSTRAINT "bnpl_plans_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bnpl_plans" ADD CONSTRAINT "bnpl_plans_currency_currencies_code_fk" FOREIGN KEY ("currency") REFERENCES "public"."currencies"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bnpl_plans" ADD CONSTRAINT "bnpl_plans_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bnpl_plans" ADD CONSTRAINT "bnpl_plans_category_fk" FOREIGN KEY ("category_id","tenant_id") REFERENCES "public"."categories"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bnpl_plans" ADD CONSTRAINT "bnpl_plans_cash_fk" FOREIGN KEY ("cash_account_id","tenant_id") REFERENCES "public"."financial_accounts"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bnpl_plans" ADD CONSTRAINT "bnpl_plans_ledger_fk" FOREIGN KEY ("ledger_account_id","tenant_id") REFERENCES "public"."ledger_accounts"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bnpl_plans" ADD CONSTRAINT "bnpl_plans_purchase_fk" FOREIGN KEY ("purchase_transaction_id","tenant_id") REFERENCES "public"."transactions"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bnpl_plans" ADD CONSTRAINT "bnpl_plans_settlement_fk" FOREIGN KEY ("settlement_transaction_id","tenant_id") REFERENCES "public"."transactions"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "bnpl_installments_due_idx" ON "bnpl_installments" USING btree ("tenant_id","due_date");--> statement-breakpoint
CREATE INDEX "bnpl_plans_tenant_idx" ON "bnpl_plans" USING btree ("tenant_id");