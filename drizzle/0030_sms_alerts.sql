ALTER TYPE "public"."capture_channel" ADD VALUE 'sms';--> statement-breakpoint
ALTER TYPE "public"."capture_channel" ADD VALUE 'screenshot';--> statement-breakpoint
CREATE TABLE "sms_extractions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"created_by_user_id" text,
	"source" text NOT NULL,
	"message_hash" text,
	"snippet" text,
	"kind" text NOT NULL,
	"fields" jsonb NOT NULL,
	"status" text NOT NULL,
	"candidate_account_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"draft_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "sms_extractions_source" CHECK ("sms_extractions"."source" in ('paste', 'screenshot')),
	CONSTRAINT "sms_extractions_status" CHECK ("sms_extractions"."status" in ('draft', 'needs_account', 'needs_review', 'no_transaction', 'dismissed')),
	CONSTRAINT "sms_extractions_snippet_len" CHECK ("sms_extractions"."snippet" is null or char_length("sms_extractions"."snippet") <= 400)
);
--> statement-breakpoint
CREATE TABLE "sms_settings" (
	"tenant_id" uuid PRIMARY KEY NOT NULL,
	"retention_days" integer DEFAULT 30 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sms_settings_retention" CHECK ("sms_settings"."retention_days" between 1 and 365)
);
--> statement-breakpoint
ALTER TABLE "sms_extractions" ADD CONSTRAINT "sms_extractions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sms_extractions" ADD CONSTRAINT "sms_extractions_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sms_extractions" ADD CONSTRAINT "sms_extractions_draft_fk" FOREIGN KEY ("draft_id","tenant_id") REFERENCES "public"."capture_drafts"("id","tenant_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sms_settings" ADD CONSTRAINT "sms_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "sms_extractions_tenant_idx" ON "sms_extractions" USING btree ("tenant_id","created_at");--> statement-breakpoint
CREATE INDEX "sms_extractions_expiry_idx" ON "sms_extractions" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "sms_extractions_hash_idx" ON "sms_extractions" USING btree ("tenant_id","message_hash") WHERE "sms_extractions"."message_hash" is not null;