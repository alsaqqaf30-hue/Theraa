CREATE TYPE "public"."capture_channel" AS ENUM('manual', 'voice', 'chat', 'whatsapp_text', 'whatsapp_voice', 'call');--> statement-breakpoint
CREATE TYPE "public"."capture_draft_status" AS ENUM('draft', 'posted', 'discarded');--> statement-breakpoint
CREATE TYPE "public"."capture_kind" AS ENUM('expense', 'income');--> statement-breakpoint
CREATE TYPE "public"."integration_mode" AS ENUM('simulation', 'live');--> statement-breakpoint
CREATE TYPE "public"."outbound_status" AS ENUM('simulated', 'sent', 'delivered', 'read', 'failed', 'blocked');--> statement-breakpoint
CREATE TYPE "public"."reminder_channel" AS ENUM('in_app', 'whatsapp', 'call');--> statement-breakpoint
CREATE TYPE "public"."reminder_outcome" AS ENUM('sent', 'answered', 'snoozed', 'no_answer', 'failed');--> statement-breakpoint
CREATE TABLE "capture_drafts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"created_by_user_id" text NOT NULL,
	"channel" "capture_channel" NOT NULL,
	"source_event_key" text,
	"status" "capture_draft_status" DEFAULT 'draft' NOT NULL,
	"kind" "capture_kind" DEFAULT 'expense' NOT NULL,
	"amount_minor" bigint,
	"currency" char(3),
	"occurred_on" date,
	"category_id" uuid,
	"financial_account_id" uuid,
	"description" text,
	"fx_rate" numeric(28, 12),
	"transaction_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "capture_drafts_id_tenant_key" UNIQUE("id","tenant_id"),
	CONSTRAINT "capture_drafts_amount_positive" CHECK ("capture_drafts"."amount_minor" is null or "capture_drafts"."amount_minor" > 0),
	CONSTRAINT "capture_drafts_fx_positive" CHECK ("capture_drafts"."fx_rate" is null or "capture_drafts"."fx_rate" > 0),
	CONSTRAINT "capture_drafts_description_length" CHECK ("capture_drafts"."description" is null or char_length("capture_drafts"."description") <= 200),
	CONSTRAINT "capture_drafts_posted_has_txn" CHECK (("capture_drafts"."status" = 'posted') = ("capture_drafts"."transaction_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "reminder_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"slot" text NOT NULL,
	"local_date" date NOT NULL,
	"scheduled_for" timestamp with time zone NOT NULL,
	"channel" "reminder_channel" NOT NULL,
	"mode" "integration_mode" NOT NULL,
	"outcome" "reminder_outcome" NOT NULL,
	"detail" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reminder_runs_once_key" UNIQUE("user_id","slot","local_date")
);
--> statement-breakpoint
CREATE TABLE "reminder_settings" (
	"user_id" text PRIMARY KEY NOT NULL,
	"tenant_id" uuid,
	"timezone" text DEFAULT 'Asia/Dubai' NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"snoozed_until" timestamp with time zone,
	"call_retry" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reminder_slots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"slot" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"channel" "reminder_channel" DEFAULT 'in_app' NOT NULL,
	CONSTRAINT "reminder_slots_user_slot_key" UNIQUE("user_id","slot"),
	CONSTRAINT "reminder_slots_slot" CHECK ("reminder_slots"."slot" in ('10:00', '15:00', '22:00'))
);
--> statement-breakpoint
CREATE TABLE "spend_checkins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"tenant_id" uuid NOT NULL,
	"local_date" date NOT NULL,
	"channel" "capture_channel" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "spend_checkins_once_key" UNIQUE("user_id","tenant_id","local_date")
);
--> statement-breakpoint
CREATE TABLE "whatsapp_identities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"phone_e164" text NOT NULL,
	"verified_at" timestamp with time zone NOT NULL,
	"default_tenant_id" uuid,
	"allow_previews" boolean DEFAULT true NOT NULL,
	"allow_reminders" boolean DEFAULT false NOT NULL,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "whatsapp_identities_e164" CHECK ("whatsapp_identities"."phone_e164" ~ '^\+[1-9][0-9]{7,14}$')
);
--> statement-breakpoint
CREATE TABLE "whatsapp_inbound_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider_message_id" text NOT NULL,
	"sender_hash" char(64) NOT NULL,
	"identity_id" uuid,
	"message_type" text NOT NULL,
	"outcome" text NOT NULL,
	"draft_count" integer DEFAULT 0 NOT NULL,
	"mode" "integration_mode" NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "whatsapp_inbound_provider_id_key" UNIQUE("provider_message_id")
);
--> statement-breakpoint
CREATE TABLE "whatsapp_link_challenges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"phone_e164" text NOT NULL,
	"code_hash" char(64) NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "whatsapp_outbound_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"identity_id" uuid,
	"purpose" text NOT NULL,
	"dedupe_key" text,
	"mode" "integration_mode" NOT NULL,
	"status" "outbound_status" NOT NULL,
	"provider_message_id" text,
	"error_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "whatsapp_outbound_dedupe_key" UNIQUE("dedupe_key")
);
--> statement-breakpoint
ALTER TABLE "capture_drafts" ADD CONSTRAINT "capture_drafts_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "capture_drafts" ADD CONSTRAINT "capture_drafts_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "capture_drafts" ADD CONSTRAINT "capture_drafts_currency_currencies_code_fk" FOREIGN KEY ("currency") REFERENCES "public"."currencies"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "capture_drafts" ADD CONSTRAINT "capture_drafts_category_fk" FOREIGN KEY ("category_id","tenant_id") REFERENCES "public"."categories"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "capture_drafts" ADD CONSTRAINT "capture_drafts_account_fk" FOREIGN KEY ("financial_account_id","tenant_id") REFERENCES "public"."financial_accounts"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "capture_drafts" ADD CONSTRAINT "capture_drafts_transaction_fk" FOREIGN KEY ("transaction_id","tenant_id") REFERENCES "public"."transactions"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminder_runs" ADD CONSTRAINT "reminder_runs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminder_settings" ADD CONSTRAINT "reminder_settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminder_settings" ADD CONSTRAINT "reminder_settings_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reminder_slots" ADD CONSTRAINT "reminder_slots_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spend_checkins" ADD CONSTRAINT "spend_checkins_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "spend_checkins" ADD CONSTRAINT "spend_checkins_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_identities" ADD CONSTRAINT "whatsapp_identities_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_identities" ADD CONSTRAINT "whatsapp_identities_default_tenant_id_tenants_id_fk" FOREIGN KEY ("default_tenant_id") REFERENCES "public"."tenants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_inbound_events" ADD CONSTRAINT "whatsapp_inbound_events_identity_id_whatsapp_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."whatsapp_identities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_link_challenges" ADD CONSTRAINT "whatsapp_link_challenges_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whatsapp_outbound_messages" ADD CONSTRAINT "whatsapp_outbound_messages_identity_id_whatsapp_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."whatsapp_identities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "capture_drafts_event_idx" ON "capture_drafts" USING btree ("tenant_id","channel","source_event_key") WHERE "capture_drafts"."source_event_key" is not null;--> statement-breakpoint
CREATE INDEX "capture_drafts_tenant_status_idx" ON "capture_drafts" USING btree ("tenant_id","status","created_at");--> statement-breakpoint
CREATE INDEX "reminder_runs_user_idx" ON "reminder_runs" USING btree ("user_id","local_date");--> statement-breakpoint
CREATE UNIQUE INDEX "whatsapp_identities_active_phone_idx" ON "whatsapp_identities" USING btree ("phone_e164") WHERE "whatsapp_identities"."revoked_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "whatsapp_identities_active_user_idx" ON "whatsapp_identities" USING btree ("user_id") WHERE "whatsapp_identities"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "whatsapp_link_challenges_phone_idx" ON "whatsapp_link_challenges" USING btree ("phone_e164","consumed_at");--> statement-breakpoint
CREATE INDEX "whatsapp_outbound_provider_idx" ON "whatsapp_outbound_messages" USING btree ("provider_message_id");