CREATE TYPE "public"."card_charge_kind" AS ENUM('interest', 'annual_fee', 'other_fee');--> statement-breakpoint
CREATE TYPE "public"."card_reward_kind" AS ENUM('points', 'cashback');--> statement-breakpoint
CREATE TABLE "card_charges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"kind" "card_charge_kind" NOT NULL,
	"charged_on" date NOT NULL,
	"amount_minor" bigint NOT NULL,
	"transaction_id" uuid NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "card_charges_amount" CHECK ("card_charges"."amount_minor" > 0)
);
--> statement-breakpoint
CREATE TABLE "card_profiles" (
	"tenant_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"issuer" text,
	"last4" text,
	"limit_minor" bigint,
	"statement_day" smallint,
	"due_days" smallint,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "card_profiles_tenant_id_account_id_pk" PRIMARY KEY("tenant_id","account_id"),
	CONSTRAINT "card_profiles_last4" CHECK ("card_profiles"."last4" is null or "card_profiles"."last4" ~ '^[0-9]{4}$'),
	CONSTRAINT "card_profiles_limit" CHECK ("card_profiles"."limit_minor" is null or "card_profiles"."limit_minor" > 0),
	CONSTRAINT "card_profiles_days" CHECK (("card_profiles"."statement_day" is null or "card_profiles"."statement_day" between 1 and 28) and ("card_profiles"."due_days" is null or "card_profiles"."due_days" between 0 and 60))
);
--> statement-breakpoint
CREATE TABLE "card_rewards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"kind" "card_reward_kind" NOT NULL,
	"amount" bigint NOT NULL,
	"occurred_on" date NOT NULL,
	"note" text,
	"transaction_id" uuid,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "card_rewards_nonzero" CHECK ("card_rewards"."amount" <> 0),
	CONSTRAINT "card_rewards_cashback_txn" CHECK (("card_rewards"."kind" = 'cashback') = ("card_rewards"."transaction_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "card_statements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"close_date" date NOT NULL,
	"due_date" date NOT NULL,
	"statement_balance_minor" bigint NOT NULL,
	"minimum_due_minor" bigint NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "card_statements_account_close_key" UNIQUE("account_id","close_date"),
	CONSTRAINT "card_statements_amounts" CHECK ("card_statements"."statement_balance_minor" >= 0 and "card_statements"."minimum_due_minor" >= 0 and "card_statements"."minimum_due_minor" <= "card_statements"."statement_balance_minor"),
	CONSTRAINT "card_statements_dates" CHECK ("card_statements"."due_date" >= "card_statements"."close_date")
);
--> statement-breakpoint
ALTER TABLE "card_charges" ADD CONSTRAINT "card_charges_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "card_charges" ADD CONSTRAINT "card_charges_account_fk" FOREIGN KEY ("account_id","tenant_id") REFERENCES "public"."financial_accounts"("id","tenant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "card_charges" ADD CONSTRAINT "card_charges_txn_fk" FOREIGN KEY ("transaction_id","tenant_id") REFERENCES "public"."transactions"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "card_profiles" ADD CONSTRAINT "card_profiles_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "card_profiles" ADD CONSTRAINT "card_profiles_account_fk" FOREIGN KEY ("account_id","tenant_id") REFERENCES "public"."financial_accounts"("id","tenant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "card_rewards" ADD CONSTRAINT "card_rewards_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "card_rewards" ADD CONSTRAINT "card_rewards_account_fk" FOREIGN KEY ("account_id","tenant_id") REFERENCES "public"."financial_accounts"("id","tenant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "card_rewards" ADD CONSTRAINT "card_rewards_txn_fk" FOREIGN KEY ("transaction_id","tenant_id") REFERENCES "public"."transactions"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "card_statements" ADD CONSTRAINT "card_statements_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "card_statements" ADD CONSTRAINT "card_statements_account_fk" FOREIGN KEY ("account_id","tenant_id") REFERENCES "public"."financial_accounts"("id","tenant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "card_statements_due_idx" ON "card_statements" USING btree ("tenant_id","due_date");