CREATE TABLE "duplicate_exceptions" (
	"tenant_id" uuid NOT NULL,
	"a_id" uuid NOT NULL,
	"b_id" uuid NOT NULL,
	"decided_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "duplicate_exceptions_tenant_id_a_id_b_id_pk" PRIMARY KEY("tenant_id","a_id","b_id"),
	CONSTRAINT "duplicate_exceptions_ordered" CHECK ("duplicate_exceptions"."a_id" < "duplicate_exceptions"."b_id")
);
--> statement-breakpoint
CREATE TABLE "transaction_tags" (
	"tenant_id" uuid NOT NULL,
	"transaction_id" uuid NOT NULL,
	"tag" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "transaction_tags_transaction_id_tag_pk" PRIMARY KEY("transaction_id","tag"),
	CONSTRAINT "transaction_tags_length" CHECK (char_length("transaction_tags"."tag") between 1 and 30)
);
--> statement-breakpoint
ALTER TABLE "duplicate_exceptions" ADD CONSTRAINT "duplicate_exceptions_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "duplicate_exceptions" ADD CONSTRAINT "duplicate_exceptions_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "duplicate_exceptions" ADD CONSTRAINT "duplicate_exceptions_a_id_tenant_id_transactions_id_tenant_id_fk" FOREIGN KEY ("a_id","tenant_id") REFERENCES "public"."transactions"("id","tenant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "duplicate_exceptions" ADD CONSTRAINT "duplicate_exceptions_b_id_tenant_id_transactions_id_tenant_id_fk" FOREIGN KEY ("b_id","tenant_id") REFERENCES "public"."transactions"("id","tenant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transaction_tags" ADD CONSTRAINT "transaction_tags_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transaction_tags" ADD CONSTRAINT "transaction_tags_transaction_id_tenant_id_transactions_id_tenant_id_fk" FOREIGN KEY ("transaction_id","tenant_id") REFERENCES "public"."transactions"("id","tenant_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "transaction_tags_tenant_tag_idx" ON "transaction_tags" USING btree ("tenant_id","tag");