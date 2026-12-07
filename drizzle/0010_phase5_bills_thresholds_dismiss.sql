CREATE TABLE "recurring_dismissals" (
	"tenant_id" uuid NOT NULL,
	"key" text NOT NULL,
	"dismissed_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recurring_dismissals_tenant_id_key_pk" PRIMARY KEY("tenant_id","key")
);
--> statement-breakpoint
ALTER TABLE "notification_prefs" ADD COLUMN "budget_threshold" integer DEFAULT 80 NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_prefs" ADD COLUMN "summary_hour" integer DEFAULT 9 NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_prefs" ADD COLUMN "bill_reminders" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "notification_prefs" ADD COLUMN "bill_days_before" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "recurring_dismissals" ADD CONSTRAINT "recurring_dismissals_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurring_dismissals" ADD CONSTRAINT "recurring_dismissals_dismissed_by_users_id_fk" FOREIGN KEY ("dismissed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_prefs" ADD CONSTRAINT "notification_prefs_threshold" CHECK ("notification_prefs"."budget_threshold" between 50 and 95);--> statement-breakpoint
ALTER TABLE "notification_prefs" ADD CONSTRAINT "notification_prefs_hour" CHECK ("notification_prefs"."summary_hour" between 6 and 22);--> statement-breakpoint
ALTER TABLE "notification_prefs" ADD CONSTRAINT "notification_prefs_bill_days" CHECK ("notification_prefs"."bill_days_before" between 0 and 7);