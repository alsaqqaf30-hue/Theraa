CREATE TABLE "statement_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"financial_account_id" uuid,
	"file_name" text NOT NULL,
	"file_hash" text NOT NULL,
	"format" text NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text NOT NULL,
	"mapping" jsonb,
	"date_format" text,
	"raw_table" jsonb NOT NULL,
	"opening_balance_minor" bigint,
	"closing_balance_minor" bigint,
	"row_count" integer DEFAULT 0 NOT NULL,
	"posted_count" integer DEFAULT 0 NOT NULL,
	"errors" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "statement_imports_id_tenant_key" UNIQUE("id","tenant_id"),
	CONSTRAINT "statement_imports_status" CHECK ("statement_imports"."status" in ('needs_mapping', 'staged', 'committed', 'partly_committed', 'rolled_back')),
	CONSTRAINT "statement_imports_format" CHECK ("statement_imports"."format" in ('csv', 'xlsx')),
	CONSTRAINT "statement_imports_date_format" CHECK ("statement_imports"."date_format" is null or "statement_imports"."date_format" in ('YMD', 'DMY', 'MDY'))
);
--> statement-breakpoint
CREATE TABLE "statement_rows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"import_id" uuid NOT NULL,
	"row_no" integer NOT NULL,
	"raw" jsonb NOT NULL,
	"occurred_on" date,
	"description" text,
	"amount_minor" bigint,
	"balance_minor" bigint,
	"reference" text,
	"category_id" uuid,
	"status" text NOT NULL,
	"issues" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"fingerprint" text,
	"matched_transaction_id" uuid,
	"transaction_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "statement_rows_status" CHECK ("statement_rows"."status" in ('pending', 'approved', 'rejected', 'duplicate', 'posted', 'rolled_back')),
	CONSTRAINT "statement_rows_posted" CHECK (("statement_rows"."status" in ('posted', 'rolled_back')) = ("statement_rows"."transaction_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "statement_imports" ADD CONSTRAINT "statement_imports_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statement_imports" ADD CONSTRAINT "statement_imports_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statement_imports" ADD CONSTRAINT "statement_imports_account_fk" FOREIGN KEY ("financial_account_id","tenant_id") REFERENCES "public"."financial_accounts"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statement_rows" ADD CONSTRAINT "statement_rows_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statement_rows" ADD CONSTRAINT "statement_rows_import_fk" FOREIGN KEY ("import_id","tenant_id") REFERENCES "public"."statement_imports"("id","tenant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statement_rows" ADD CONSTRAINT "statement_rows_category_fk" FOREIGN KEY ("category_id","tenant_id") REFERENCES "public"."categories"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statement_rows" ADD CONSTRAINT "statement_rows_txn_fk" FOREIGN KEY ("transaction_id","tenant_id") REFERENCES "public"."transactions"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statement_rows" ADD CONSTRAINT "statement_rows_match_fk" FOREIGN KEY ("matched_transaction_id","tenant_id") REFERENCES "public"."transactions"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "statement_imports_tenant_idx" ON "statement_imports" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "statement_rows_import_idx" ON "statement_rows" USING btree ("tenant_id","import_id","row_no");--> statement-breakpoint
CREATE INDEX "statement_rows_fingerprint_idx" ON "statement_rows" USING btree ("tenant_id","fingerprint");