CREATE TYPE "public"."commitment_frequency" AS ENUM('once', 'weekly', 'monthly', 'yearly');--> statement-breakpoint
CREATE TYPE "public"."commitment_status" AS ENUM('active', 'paused', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."month_end_rule" AS ENUM('last_day', 'skip');--> statement-breakpoint
CREATE TYPE "public"."occurrence_status" AS ENUM('drafted', 'paid', 'skipped');--> statement-breakpoint
CREATE TABLE "commitment_occurrences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"commitment_id" uuid NOT NULL,
	"due_date" date NOT NULL,
	"status" "occurrence_status" NOT NULL,
	"draft_id" uuid,
	"transaction_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commitment_occurrences_once_key" UNIQUE("commitment_id","due_date"),
	CONSTRAINT "commitment_occurrences_transaction_key" UNIQUE("transaction_id"),
	CONSTRAINT "commitment_occurrences_paid_has_txn" CHECK (("commitment_occurrences"."status" = 'paid') = ("commitment_occurrences"."transaction_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "commitments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"kind" "capture_kind" DEFAULT 'expense' NOT NULL,
	"name" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"currency" char(3) NOT NULL,
	"category_id" uuid,
	"financial_account_id" uuid,
	"frequency" "commitment_frequency" NOT NULL,
	"interval" smallint DEFAULT 1 NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date,
	"month_end_rule" "month_end_rule" DEFAULT 'last_day' NOT NULL,
	"status" "commitment_status" DEFAULT 'active' NOT NULL,
	"created_by_user_id" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commitments_id_tenant_key" UNIQUE("id","tenant_id"),
	CONSTRAINT "commitments_amount_positive" CHECK ("commitments"."amount_minor" > 0),
	CONSTRAINT "commitments_interval" CHECK ("commitments"."interval" between 1 and 24),
	CONSTRAINT "commitments_name_length" CHECK (char_length("commitments"."name") between 1 and 120),
	CONSTRAINT "commitments_end_after_start" CHECK ("commitments"."end_date" is null or "commitments"."end_date" >= "commitments"."start_date")
);
--> statement-breakpoint
CREATE TABLE "workspace_invitations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"email" text NOT NULL,
	"role" "membership_role" NOT NULL,
	"token_hash" char(64) NOT NULL,
	"invited_by_user_id" text,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"accepted_by_user_id" text,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_invitations_token_key" UNIQUE("token_hash"),
	CONSTRAINT "workspace_invitations_not_owner" CHECK ("workspace_invitations"."role" <> 'owner')
);
--> statement-breakpoint
ALTER TABLE "capture_drafts" ADD COLUMN "splits" jsonb;--> statement-breakpoint
ALTER TABLE "capture_drafts" ADD COLUMN "commitment_id" uuid;--> statement-breakpoint
ALTER TABLE "capture_drafts" ADD COLUMN "commitment_due_date" date;--> statement-breakpoint
ALTER TABLE "commitment_occurrences" ADD CONSTRAINT "commitment_occurrences_commitment_fk" FOREIGN KEY ("commitment_id","tenant_id") REFERENCES "public"."commitments"("id","tenant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commitment_occurrences" ADD CONSTRAINT "commitment_occurrences_transaction_fk" FOREIGN KEY ("transaction_id","tenant_id") REFERENCES "public"."transactions"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_currency_currencies_code_fk" FOREIGN KEY ("currency") REFERENCES "public"."currencies"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_category_fk" FOREIGN KEY ("category_id","tenant_id") REFERENCES "public"."categories"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "commitments" ADD CONSTRAINT "commitments_account_fk" FOREIGN KEY ("financial_account_id","tenant_id") REFERENCES "public"."financial_accounts"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_invitations" ADD CONSTRAINT "workspace_invitations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_invitations" ADD CONSTRAINT "workspace_invitations_invited_by_user_id_users_id_fk" FOREIGN KEY ("invited_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "workspace_invitations" ADD CONSTRAINT "workspace_invitations_accepted_by_user_id_users_id_fk" FOREIGN KEY ("accepted_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "workspace_invitations_tenant_idx" ON "workspace_invitations" USING btree ("tenant_id","created_at");