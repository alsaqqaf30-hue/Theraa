CREATE TABLE "dashboard_prefs" (
	"tenant_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"widget_order" jsonb NOT NULL,
	"hidden_widgets" jsonb NOT NULL,
	"mask_amounts" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dashboard_prefs_tenant_id_user_id_pk" PRIMARY KEY("tenant_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "dashboard_prefs" ADD CONSTRAINT "dashboard_prefs_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dashboard_prefs" ADD CONSTRAINT "dashboard_prefs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;