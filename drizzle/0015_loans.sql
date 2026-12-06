CREATE TYPE "public"."loan_direction" AS ENUM('borrowed', 'lent');--> statement-breakpoint
CREATE TYPE "public"."loan_payment_kind" AS ENUM('installment', 'extra', 'writeoff');--> statement-breakpoint
CREATE TABLE "loan_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"loan_id" uuid NOT NULL,
	"kind" "loan_payment_kind" NOT NULL,
	"installment_no" smallint,
	"paid_on" date NOT NULL,
	"principal_minor" bigint NOT NULL,
	"interest_minor" bigint DEFAULT 0 NOT NULL,
	"transaction_id" uuid NOT NULL,
	"note" text,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loan_payments_amounts" CHECK ("loan_payments"."principal_minor" >= 0 and "loan_payments"."interest_minor" >= 0 and "loan_payments"."principal_minor" + "loan_payments"."interest_minor" > 0),
	CONSTRAINT "loan_payments_installment" CHECK (("loan_payments"."kind" = 'installment') = ("loan_payments"."installment_no" is not null))
);
--> statement-breakpoint
CREATE TABLE "loans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"direction" "loan_direction" NOT NULL,
	"counterparty" text NOT NULL,
	"principal_minor" bigint NOT NULL,
	"currency" char(3) NOT NULL,
	"annual_rate_bp" integer DEFAULT 0 NOT NULL,
	"term_months" smallint NOT NULL,
	"start_date" date NOT NULL,
	"first_due_date" date NOT NULL,
	"ledger_account_id" uuid NOT NULL,
	"cash_account_id" uuid,
	"disbursement_transaction_id" uuid,
	"reminders" boolean DEFAULT true NOT NULL,
	"notes" text,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "loans_id_tenant_key" UNIQUE("id","tenant_id"),
	CONSTRAINT "loans_principal_positive" CHECK ("loans"."principal_minor" > 0),
	CONSTRAINT "loans_rate_range" CHECK ("loans"."annual_rate_bp" between 0 and 10000),
	CONSTRAINT "loans_term_range" CHECK ("loans"."term_months" between 1 and 600),
	CONSTRAINT "loans_counterparty_length" CHECK (char_length("loans"."counterparty") between 1 and 120)
);
--> statement-breakpoint
ALTER TABLE "loan_payments" ADD CONSTRAINT "loan_payments_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_payments" ADD CONSTRAINT "loan_payments_loan_fk" FOREIGN KEY ("loan_id","tenant_id") REFERENCES "public"."loans"("id","tenant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loan_payments" ADD CONSTRAINT "loan_payments_txn_fk" FOREIGN KEY ("transaction_id","tenant_id") REFERENCES "public"."transactions"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_currency_currencies_code_fk" FOREIGN KEY ("currency") REFERENCES "public"."currencies"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_ledger_fk" FOREIGN KEY ("ledger_account_id","tenant_id") REFERENCES "public"."ledger_accounts"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_cash_fk" FOREIGN KEY ("cash_account_id","tenant_id") REFERENCES "public"."financial_accounts"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "loans" ADD CONSTRAINT "loans_disbursement_fk" FOREIGN KEY ("disbursement_transaction_id","tenant_id") REFERENCES "public"."transactions"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "loan_payments_loan_idx" ON "loan_payments" USING btree ("loan_id");--> statement-breakpoint
CREATE INDEX "loans_tenant_idx" ON "loans" USING btree ("tenant_id");