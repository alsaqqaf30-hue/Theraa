CREATE TABLE "account_reconciliations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"financial_account_id" uuid NOT NULL,
	"statement_date" date NOT NULL,
	"statement_balance_minor" bigint NOT NULL,
	"recorded_balance_minor" bigint NOT NULL,
	"difference_minor" bigint NOT NULL,
	"status" text NOT NULL,
	"adjustment_transaction_id" uuid,
	"reconciled_at" timestamp with time zone,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_reconciliations_status" CHECK ("account_reconciliations"."status" in ('open', 'closed')),
	CONSTRAINT "account_reconciliations_closed" CHECK (("account_reconciliations"."status" = 'closed') = ("account_reconciliations"."reconciled_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "pending" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "account_reconciliations" ADD CONSTRAINT "account_reconciliations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_reconciliations" ADD CONSTRAINT "account_reconciliations_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_reconciliations" ADD CONSTRAINT "account_reconciliations_account_fk" FOREIGN KEY ("financial_account_id","tenant_id") REFERENCES "public"."financial_accounts"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_reconciliations" ADD CONSTRAINT "account_reconciliations_adj_fk" FOREIGN KEY ("adjustment_transaction_id","tenant_id") REFERENCES "public"."transactions"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_reconciliations_account_idx" ON "account_reconciliations" USING btree ("tenant_id","financial_account_id","statement_date");