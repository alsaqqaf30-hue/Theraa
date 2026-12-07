CREATE TABLE "giving_targets" (
	"tenant_id" uuid NOT NULL,
	"year" integer NOT NULL,
	"target_minor" bigint NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "giving_targets_tenant_id_year_pk" PRIMARY KEY("tenant_id","year"),
	CONSTRAINT "giving_targets_amount" CHECK ("giving_targets"."target_minor" > 0),
	CONSTRAINT "giving_targets_year" CHECK ("giving_targets"."year" between 2000 and 2100)
);
--> statement-breakpoint
CREATE TABLE "personal_receivable_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"receivable_id" uuid NOT NULL,
	"amount_minor" bigint NOT NULL,
	"paid_on" date NOT NULL,
	"transaction_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "personal_receivable_payments_amount" CHECK ("personal_receivable_payments"."amount_minor" > 0)
);
--> statement-breakpoint
CREATE TABLE "personal_receivables" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"person" text NOT NULL,
	"description" text,
	"amount_minor" bigint NOT NULL,
	"currency" text NOT NULL,
	"incurred_on" date NOT NULL,
	"transaction_id" uuid NOT NULL,
	"created_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "personal_receivables_id_tenant_key" UNIQUE("id","tenant_id"),
	CONSTRAINT "personal_receivables_amount" CHECK ("personal_receivables"."amount_minor" > 0)
);
--> statement-breakpoint
CREATE TABLE "personal_recipients" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"name" text NOT NULL,
	"relation" text,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "personal_recipients_id_tenant_key" UNIQUE("id","tenant_id"),
	CONSTRAINT "personal_recipients_name" CHECK (length(trim("personal_recipients"."name")) between 1 and 80)
);
--> statement-breakpoint
CREATE TABLE "transaction_recipients" (
	"tenant_id" uuid NOT NULL,
	"transaction_id" uuid NOT NULL,
	"recipient_id" uuid NOT NULL,
	CONSTRAINT "transaction_recipients_tenant_id_transaction_id_pk" PRIMARY KEY("tenant_id","transaction_id")
);
--> statement-breakpoint
ALTER TABLE "giving_targets" ADD CONSTRAINT "giving_targets_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_receivable_payments" ADD CONSTRAINT "personal_receivable_payments_rec_fk" FOREIGN KEY ("receivable_id","tenant_id") REFERENCES "public"."personal_receivables"("id","tenant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_receivable_payments" ADD CONSTRAINT "personal_receivable_payments_txn_fk" FOREIGN KEY ("transaction_id","tenant_id") REFERENCES "public"."transactions"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_receivables" ADD CONSTRAINT "personal_receivables_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_receivables" ADD CONSTRAINT "personal_receivables_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_receivables" ADD CONSTRAINT "personal_receivables_txn_fk" FOREIGN KEY ("transaction_id","tenant_id") REFERENCES "public"."transactions"("id","tenant_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "personal_recipients" ADD CONSTRAINT "personal_recipients_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transaction_recipients" ADD CONSTRAINT "transaction_recipients_txn_fk" FOREIGN KEY ("transaction_id","tenant_id") REFERENCES "public"."transactions"("id","tenant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transaction_recipients" ADD CONSTRAINT "transaction_recipients_recipient_fk" FOREIGN KEY ("recipient_id","tenant_id") REFERENCES "public"."personal_recipients"("id","tenant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "personal_receivable_payments_rec_idx" ON "personal_receivable_payments" USING btree ("receivable_id");--> statement-breakpoint
CREATE INDEX "personal_receivables_tenant_idx" ON "personal_receivables" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "personal_recipients_tenant_idx" ON "personal_recipients" USING btree ("tenant_id");--> statement-breakpoint
CREATE INDEX "transaction_recipients_recipient_idx" ON "transaction_recipients" USING btree ("recipient_id");