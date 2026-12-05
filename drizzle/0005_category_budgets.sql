CREATE TABLE "category_budgets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	"month" date NOT NULL,
	"amount_minor" bigint NOT NULL,
	"currency" char(3) NOT NULL,
	"created_by_user_id" text,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "category_budgets_id_tenant_key" UNIQUE("id","tenant_id"),
	CONSTRAINT "category_budgets_tenant_category_month_key" UNIQUE("tenant_id","category_id","month"),
	CONSTRAINT "category_budgets_amount_positive" CHECK ("category_budgets"."amount_minor" > 0),
	CONSTRAINT "category_budgets_month_first_day" CHECK (extract(day from "category_budgets"."month") = 1)
);
--> statement-breakpoint
ALTER TABLE "category_budgets" ADD CONSTRAINT "category_budgets_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category_budgets" ADD CONSTRAINT "category_budgets_currency_currencies_code_fk" FOREIGN KEY ("currency") REFERENCES "public"."currencies"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category_budgets" ADD CONSTRAINT "category_budgets_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category_budgets" ADD CONSTRAINT "category_budgets_category_fk" FOREIGN KEY ("category_id","tenant_id") REFERENCES "public"."categories"("id","tenant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "category_budgets_tenant_month_idx" ON "category_budgets" USING btree ("tenant_id","month");--> statement-breakpoint
-- A budget amount is always in the workspace base currency, and only expense
-- categories can carry a spending budget. Enforced here as well as in the
-- service so a buggy caller cannot store a budget the UI would misreport.
CREATE OR REPLACE FUNCTION category_budgets_guard() RETURNS trigger AS $$
DECLARE
  base char(3);
  cat_kind category_kind;
BEGIN
  SELECT base_currency INTO base FROM tenants WHERE id = NEW.tenant_id;
  IF NEW.currency IS DISTINCT FROM base THEN
    RAISE EXCEPTION 'category budget currency % must equal the workspace base currency %', NEW.currency, base
      USING ERRCODE = 'check_violation', CONSTRAINT = 'category_budgets_base_currency';
  END IF;
  SELECT kind INTO cat_kind FROM categories WHERE id = NEW.category_id AND tenant_id = NEW.tenant_id;
  IF cat_kind IS DISTINCT FROM 'expense' THEN
    RAISE EXCEPTION 'category budgets are only allowed on expense categories'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'category_budgets_expense_category';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.tenant_id <> OLD.tenant_id THEN
    RAISE EXCEPTION 'category budget cannot move between workspaces'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'category_budgets_tenant_immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER category_budgets_guard
  BEFORE INSERT OR UPDATE ON category_budgets
  FOR EACH ROW EXECUTE FUNCTION category_budgets_guard();
