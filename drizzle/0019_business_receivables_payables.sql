CREATE TYPE "public"."biz_confidence" AS ENUM('high', 'medium', 'low');--> statement-breakpoint
CREATE TYPE "public"."biz_doc_kind" AS ENUM('invoice', 'bill');--> statement-breakpoint
CREATE TYPE "public"."biz_doc_status" AS ENUM('draft', 'submitted', 'approved', 'issued', 'rejected', 'void');--> statement-breakpoint
CREATE TYPE "public"."biz_event_kind" AS ENUM('payment', 'credit_note', 'write_off');--> statement-breakpoint
CREATE TYPE "public"."party_kind" AS ENUM('client', 'supplier');--> statement-breakpoint
CREATE TABLE "biz_doc_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"doc_id" uuid NOT NULL,
	"kind" "biz_event_kind" NOT NULL,
	"amount_minor" bigint NOT NULL,
	"occurred_on" date NOT NULL,
	"transaction_id" uuid NOT NULL,
	"note" text,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "biz_doc_events_amount" CHECK ("biz_doc_events"."amount_minor" > 0)
);
--> statement-breakpoint
CREATE TABLE "biz_doc_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"doc_id" uuid NOT NULL,
	"line_no" smallint NOT NULL,
	"description" text NOT NULL,
	"quantity" numeric(12, 3) NOT NULL,
	"unit_price_minor" bigint NOT NULL,
	"tax_rate_bp" integer DEFAULT 0 NOT NULL,
	"category_id" uuid NOT NULL,
	"net_minor" bigint NOT NULL,
	"tax_minor" bigint NOT NULL,
	CONSTRAINT "biz_doc_lines_doc_line_key" UNIQUE("doc_id","line_no"),
	CONSTRAINT "biz_doc_lines_amounts" CHECK ("biz_doc_lines"."net_minor" > 0 and "biz_doc_lines"."tax_minor" >= 0 and "biz_doc_lines"."tax_rate_bp" between 0 and 10000)
);
--> statement-breakpoint
CREATE TABLE "biz_docs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"kind" "biz_doc_kind" NOT NULL,
	"party_id" uuid NOT NULL,
	"number" text NOT NULL,
	"issue_date" date NOT NULL,
	"due_date" date NOT NULL,
	"currency" char(3) NOT NULL,
	"status" "biz_doc_status" DEFAULT 'draft' NOT NULL,
	"subtotal_minor" bigint NOT NULL,
	"tax_minor" bigint NOT NULL,
	"total_minor" bigint NOT NULL,
	"posting_transaction_id" uuid,
	"expected_date" date,
	"confidence" "biz_confidence" DEFAULT 'medium' NOT NULL,
	"client_id" uuid,
	"notes" text,
	"created_by_user_id" text,
	"submitted_by_user_id" text,
	"approved_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "biz_docs_id_tenant_key" UNIQUE("id","tenant_id"),
	CONSTRAINT "biz_docs_totals" CHECK ("biz_docs"."subtotal_minor" >= 0 and "biz_docs"."tax_minor" >= 0 and "biz_docs"."total_minor" = "biz_docs"."subtotal_minor" + "biz_docs"."tax_minor" and "biz_docs"."total_minor" > 0),
	CONSTRAINT "biz_docs_dates" CHECK ("biz_docs"."due_date" >= "biz_docs"."issue_date"),
	CONSTRAINT "biz_docs_number_length" CHECK (char_length("biz_docs"."number") between 1 and 60)
);
--> statement-breakpoint
CREATE TABLE "business_settings" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"bill_approval_required" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "parties" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"kind" "party_kind" NOT NULL,
	"name" text NOT NULL,
	"email" text,
	"phone" text,
	"tax_id" text,
	"payment_terms_days" smallint DEFAULT 30 NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_at" timestamp with time zone,
	CONSTRAINT "parties_id_tenant_key" UNIQUE("id","tenant_id"),
	CONSTRAINT "parties_name_length" CHECK (char_length("parties"."name") between 1 and 160),
	CONSTRAINT "parties_terms" CHECK ("parties"."payment_terms_days" between 0 and 365)
);
--> statement-breakpoint
ALTER TABLE "biz_doc_events" ADD CONSTRAINT "biz_doc_events_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "biz_doc_events" ADD CONSTRAINT "biz_doc_events_doc_fk" FOREIGN KEY ("doc_id","tenant_id") REFERENCES "public"."biz_docs"("id","tenant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "biz_doc_events" ADD CONSTRAINT "biz_doc_events_txn_fk" FOREIGN KEY ("transaction_id","tenant_id") REFERENCES "public"."transactions"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "biz_doc_lines" ADD CONSTRAINT "biz_doc_lines_doc_fk" FOREIGN KEY ("doc_id","tenant_id") REFERENCES "public"."biz_docs"("id","tenant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "biz_doc_lines" ADD CONSTRAINT "biz_doc_lines_category_fk" FOREIGN KEY ("category_id","tenant_id") REFERENCES "public"."categories"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "biz_docs" ADD CONSTRAINT "biz_docs_currency_currencies_code_fk" FOREIGN KEY ("currency") REFERENCES "public"."currencies"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "biz_docs" ADD CONSTRAINT "biz_docs_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "biz_docs" ADD CONSTRAINT "biz_docs_submitted_by_user_id_users_id_fk" FOREIGN KEY ("submitted_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "biz_docs" ADD CONSTRAINT "biz_docs_approved_by_user_id_users_id_fk" FOREIGN KEY ("approved_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "biz_docs" ADD CONSTRAINT "biz_docs_party_fk" FOREIGN KEY ("party_id","tenant_id") REFERENCES "public"."parties"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "biz_docs" ADD CONSTRAINT "biz_docs_client_fk" FOREIGN KEY ("client_id","tenant_id") REFERENCES "public"."parties"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "biz_docs" ADD CONSTRAINT "biz_docs_posting_fk" FOREIGN KEY ("posting_transaction_id","tenant_id") REFERENCES "public"."transactions"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "business_settings" ADD CONSTRAINT "business_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "parties" ADD CONSTRAINT "parties_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "biz_doc_events_doc_idx" ON "biz_doc_events" USING btree ("doc_id");--> statement-breakpoint
CREATE INDEX "biz_docs_tenant_kind_idx" ON "biz_docs" USING btree ("tenant_id","kind","due_date");--> statement-breakpoint
CREATE UNIQUE INDEX "biz_docs_invoice_number_idx" ON "biz_docs" USING btree ("tenant_id","number") WHERE "biz_docs"."kind" = 'invoice' and "biz_docs"."status" <> 'void';--> statement-breakpoint
CREATE INDEX "parties_tenant_kind_idx" ON "parties" USING btree ("tenant_id","kind");