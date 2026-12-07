CREATE TABLE "budget_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"items" jsonb NOT NULL,
	"currency" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "budget_templates_name" CHECK (length(trim("budget_templates"."name")) between 1 and 80)
);
--> statement-breakpoint
CREATE TABLE "category_targets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"month" date,
	"amount_minor" bigint NOT NULL,
	"snoozed" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "category_targets_amount" CHECK ("category_targets"."amount_minor" >= 0),
	CONSTRAINT "category_targets_month_first" CHECK ("category_targets"."month" is null or extract(day from "category_targets"."month") = 1),
	CONSTRAINT "category_targets_snooze_month" CHECK (not "category_targets"."snoozed" or "category_targets"."month" is not null)
);
--> statement-breakpoint
CREATE TABLE "envelope_allocations" (
	"tenant_id" uuid NOT NULL,
	"month" date NOT NULL,
	"category_id" uuid NOT NULL,
	"amount_minor" bigint NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "envelope_allocations_tenant_id_month_category_id_pk" PRIMARY KEY("tenant_id","month","category_id"),
	CONSTRAINT "envelope_allocations_amount" CHECK ("envelope_allocations"."amount_minor" >= 0)
);
--> statement-breakpoint
CREATE TABLE "envelope_policies" (
	"tenant_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"policy" text NOT NULL,
	"refill_minor" bigint,
	CONSTRAINT "envelope_policies_tenant_id_category_id_pk" PRIMARY KEY("tenant_id","category_id"),
	CONSTRAINT "envelope_policies_policy" CHECK ("envelope_policies"."policy" in ('reset', 'carry', 'refill')),
	CONSTRAINT "envelope_policies_refill" CHECK (("envelope_policies"."policy" = 'refill') = ("envelope_policies"."refill_minor" is not null and "envelope_policies"."refill_minor" > 0))
);
--> statement-breakpoint
CREATE TABLE "envelope_rollovers" (
	"tenant_id" uuid NOT NULL,
	"from_month" date NOT NULL,
	"category_id" uuid NOT NULL,
	"policy" text NOT NULL,
	"amount_minor" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "envelope_rollovers_tenant_id_from_month_category_id_pk" PRIMARY KEY("tenant_id","from_month","category_id")
);
--> statement-breakpoint
CREATE TABLE "period_budgets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"period" text NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"amount_minor" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "period_budgets_period" CHECK ("period_budgets"."period" in ('week', 'year', 'custom')),
	CONSTRAINT "period_budgets_range" CHECK ("period_budgets"."end_date" >= "period_budgets"."start_date"),
	CONSTRAINT "period_budgets_amount" CHECK ("period_budgets"."amount_minor" > 0)
);
--> statement-breakpoint
ALTER TABLE "budget_templates" ADD CONSTRAINT "budget_templates_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category_targets" ADD CONSTRAINT "category_targets_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category_targets" ADD CONSTRAINT "category_targets_category_fk" FOREIGN KEY ("category_id","tenant_id") REFERENCES "public"."categories"("id","tenant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "envelope_allocations" ADD CONSTRAINT "envelope_allocations_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "envelope_allocations" ADD CONSTRAINT "envelope_allocations_category_fk" FOREIGN KEY ("category_id","tenant_id") REFERENCES "public"."categories"("id","tenant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "envelope_policies" ADD CONSTRAINT "envelope_policies_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "envelope_policies" ADD CONSTRAINT "envelope_policies_category_fk" FOREIGN KEY ("category_id","tenant_id") REFERENCES "public"."categories"("id","tenant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "envelope_rollovers" ADD CONSTRAINT "envelope_rollovers_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_budgets" ADD CONSTRAINT "period_budgets_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_budgets" ADD CONSTRAINT "period_budgets_category_fk" FOREIGN KEY ("category_id","tenant_id") REFERENCES "public"."categories"("id","tenant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "budget_templates_tenant_idx" ON "budget_templates" USING btree ("tenant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "category_targets_standing_key" ON "category_targets" USING btree ("tenant_id","category_id") WHERE "category_targets"."month" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "category_targets_month_key" ON "category_targets" USING btree ("tenant_id","category_id","month") WHERE "category_targets"."month" is not null;--> statement-breakpoint
CREATE INDEX "period_budgets_tenant_idx" ON "period_budgets" USING btree ("tenant_id","start_date");