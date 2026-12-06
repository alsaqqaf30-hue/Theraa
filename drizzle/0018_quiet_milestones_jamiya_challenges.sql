CREATE TYPE "public"."challenge_period" AS ENUM('weekly', 'monthly');--> statement-breakpoint
CREATE TYPE "public"."savings_group_event_kind" AS ENUM('contribution', 'payout');--> statement-breakpoint
CREATE TABLE "goal_challenges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"goal_id" uuid NOT NULL,
	"period" "challenge_period" NOT NULL,
	"target_minor" bigint NOT NULL,
	"start_date" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "goal_challenges_goal_key" UNIQUE("goal_id"),
	CONSTRAINT "goal_challenges_target" CHECK ("goal_challenges"."target_minor" > 0)
);
--> statement-breakpoint
CREATE TABLE "savings_group_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	"kind" "savings_group_event_kind" NOT NULL,
	"round" smallint NOT NULL,
	"occurred_on" date NOT NULL,
	"amount_minor" bigint NOT NULL,
	"transaction_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "savings_group_events_amount" CHECK ("savings_group_events"."amount_minor" > 0)
);
--> statement-breakpoint
CREATE TABLE "savings_groups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"members" smallint NOT NULL,
	"contribution_minor" bigint NOT NULL,
	"currency" char(3) NOT NULL,
	"start_date" date NOT NULL,
	"my_turn" smallint NOT NULL,
	"ledger_account_id" uuid NOT NULL,
	"cash_account_id" uuid NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "savings_groups_id_tenant_key" UNIQUE("id","tenant_id"),
	CONSTRAINT "savings_groups_members" CHECK ("savings_groups"."members" between 2 and 60 and "savings_groups"."my_turn" between 1 and "savings_groups"."members"),
	CONSTRAINT "savings_groups_amount" CHECK ("savings_groups"."contribution_minor" > 0),
	CONSTRAINT "savings_groups_name_length" CHECK (char_length("savings_groups"."name") between 1 and 120)
);
--> statement-breakpoint
ALTER TABLE "notification_prefs" ADD COLUMN "quiet_start" integer;--> statement-breakpoint
ALTER TABLE "notification_prefs" ADD COLUMN "quiet_end" integer;--> statement-breakpoint
ALTER TABLE "goals" ADD COLUMN "milestones" smallint[] DEFAULT '{}'::smallint[] NOT NULL;--> statement-breakpoint
ALTER TABLE "goal_challenges" ADD CONSTRAINT "goal_challenges_goal_fk" FOREIGN KEY ("goal_id","tenant_id") REFERENCES "public"."goals"("id","tenant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "savings_group_events" ADD CONSTRAINT "savings_group_events_group_fk" FOREIGN KEY ("group_id","tenant_id") REFERENCES "public"."savings_groups"("id","tenant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "savings_group_events" ADD CONSTRAINT "savings_group_events_txn_fk" FOREIGN KEY ("transaction_id","tenant_id") REFERENCES "public"."transactions"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "savings_groups" ADD CONSTRAINT "savings_groups_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "savings_groups" ADD CONSTRAINT "savings_groups_currency_currencies_code_fk" FOREIGN KEY ("currency") REFERENCES "public"."currencies"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "savings_groups" ADD CONSTRAINT "savings_groups_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "savings_groups" ADD CONSTRAINT "savings_groups_cash_fk" FOREIGN KEY ("cash_account_id","tenant_id") REFERENCES "public"."financial_accounts"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "savings_group_events_group_idx" ON "savings_group_events" USING btree ("group_id");--> statement-breakpoint
ALTER TABLE "notification_prefs" ADD CONSTRAINT "notification_prefs_quiet" CHECK (("notification_prefs"."quiet_start" is null) = ("notification_prefs"."quiet_end" is null) and ("notification_prefs"."quiet_start" is null or ("notification_prefs"."quiet_start" between 0 and 23 and "notification_prefs"."quiet_end" between 0 and 23 and "notification_prefs"."quiet_start" <> "notification_prefs"."quiet_end")));