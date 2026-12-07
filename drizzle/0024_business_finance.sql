CREATE TABLE "biz_dimensions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "biz_dimensions_name_key" UNIQUE("tenant_id","kind","name"),
	CONSTRAINT "biz_dimensions_id_tenant_key" UNIQUE("id","tenant_id"),
	CONSTRAINT "biz_dimensions_kind" CHECK ("biz_dimensions"."kind" in ('project', 'cost_center')),
	CONSTRAINT "biz_dimensions_name_len" CHECK (char_length("biz_dimensions"."name") between 1 and 80)
);
--> statement-breakpoint
CREATE TABLE "biz_reimbursements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"payee" text NOT NULL,
	"category_id" uuid NOT NULL,
	"amount_minor" bigint NOT NULL,
	"incurred_on" date NOT NULL,
	"expense_transaction_id" uuid NOT NULL,
	"settled_on" date,
	"settlement_transaction_id" uuid,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "biz_reimbursements_amount" CHECK ("biz_reimbursements"."amount_minor" > 0)
);
--> statement-breakpoint
CREATE TABLE "fixed_asset_depreciation" (
	"asset_id" uuid NOT NULL,
	"tenant_id" uuid NOT NULL,
	"period" date NOT NULL,
	"amount_minor" bigint NOT NULL,
	"transaction_id" uuid NOT NULL,
	CONSTRAINT "fixed_asset_depreciation_asset_id_period_pk" PRIMARY KEY("asset_id","period")
);
--> statement-breakpoint
CREATE TABLE "fixed_assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"cost_minor" bigint NOT NULL,
	"salvage_minor" bigint DEFAULT 0 NOT NULL,
	"life_months" integer NOT NULL,
	"method" text DEFAULT 'straight_line' NOT NULL,
	"acquired_on" date NOT NULL,
	"purchase_transaction_id" uuid,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fixed_assets_amounts" CHECK ("fixed_assets"."cost_minor" > 0 and "fixed_assets"."salvage_minor" >= 0 and "fixed_assets"."salvage_minor" < "fixed_assets"."cost_minor"),
	CONSTRAINT "fixed_assets_life" CHECK ("fixed_assets"."life_months" between 1 and 600),
	CONSTRAINT "fixed_assets_method" CHECK ("fixed_assets"."method" = 'straight_line')
);
--> statement-breakpoint
CREATE TABLE "transaction_dimensions" (
	"tenant_id" uuid NOT NULL,
	"transaction_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"dimension_id" uuid NOT NULL,
	CONSTRAINT "transaction_dimensions_transaction_id_kind_pk" PRIMARY KEY("transaction_id","kind"),
	CONSTRAINT "transaction_dimensions_kind" CHECK ("transaction_dimensions"."kind" in ('project', 'cost_center'))
);
--> statement-breakpoint
ALTER TABLE "categories" ADD COLUMN "cost_class" text;--> statement-breakpoint
ALTER TABLE "business_settings" ADD COLUMN "locked_through" date;--> statement-breakpoint
ALTER TABLE "business_settings" ADD COLUMN "owner_draw_as" text DEFAULT 'drawings' NOT NULL;--> statement-breakpoint
ALTER TABLE "biz_dimensions" ADD CONSTRAINT "biz_dimensions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "biz_reimbursements" ADD CONSTRAINT "biz_reimbursements_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "biz_reimbursements" ADD CONSTRAINT "biz_reimbursements_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "biz_reimbursements" ADD CONSTRAINT "biz_reimbursements_category_fk" FOREIGN KEY ("category_id","tenant_id") REFERENCES "public"."categories"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_asset_depreciation" ADD CONSTRAINT "fixed_asset_depreciation_asset_id_fixed_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."fixed_assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transaction_dimensions" ADD CONSTRAINT "transaction_dimensions_txn_fk" FOREIGN KEY ("transaction_id","tenant_id") REFERENCES "public"."transactions"("id","tenant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transaction_dimensions" ADD CONSTRAINT "transaction_dimensions_dim_fk" FOREIGN KEY ("dimension_id","tenant_id") REFERENCES "public"."biz_dimensions"("id","tenant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "biz_reimbursements_tenant_idx" ON "biz_reimbursements" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "fixed_asset_depreciation_tenant_idx" ON "fixed_asset_depreciation" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "fixed_assets_tenant_idx" ON "fixed_assets" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "transaction_dimensions_dim_idx" ON "transaction_dimensions" USING btree ("dimension_id");--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_cost_class" CHECK ("categories"."cost_class" is null or "categories"."cost_class" in ('direct', 'overhead'));