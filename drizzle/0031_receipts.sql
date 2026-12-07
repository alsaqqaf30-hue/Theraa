ALTER TYPE "public"."capture_channel" ADD VALUE 'receipt';--> statement-breakpoint
CREATE TABLE "receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"created_by_user_id" text,
	"source" text NOT NULL,
	"file_name" text,
	"merchant" text,
	"receipt_date" date,
	"currency" char(3),
	"gross_minor" bigint,
	"fields" jsonb NOT NULL,
	"status" text NOT NULL,
	"suggested_category_id" uuid,
	"suggestion_reason" text,
	"candidate_transaction_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"draft_id" uuid,
	"transaction_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "receipts_source" CHECK ("receipts"."source" in ('photo', 'image', 'pdf', 'text')),
	CONSTRAINT "receipts_status" CHECK ("receipts"."status" in ('review', 'match_suggested', 'matched', 'dismissed')),
	CONSTRAINT "receipts_matched" CHECK (("receipts"."status" = 'matched') = ("receipts"."transaction_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_category_fk" FOREIGN KEY ("suggested_category_id","tenant_id") REFERENCES "public"."categories"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_draft_fk" FOREIGN KEY ("draft_id","tenant_id") REFERENCES "public"."capture_drafts"("id","tenant_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_txn_fk" FOREIGN KEY ("transaction_id","tenant_id") REFERENCES "public"."transactions"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "receipts_tenant_idx" ON "receipts" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "receipts_txn_idx" ON "receipts" USING btree ("tenant_id","transaction_id");