CREATE TABLE "commitment_reschedules" (
	"tenant_id" uuid NOT NULL,
	"commitment_id" uuid NOT NULL,
	"original_date" date NOT NULL,
	"new_date" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "commitment_reschedules_commitment_id_original_date_pk" PRIMARY KEY("commitment_id","original_date"),
	CONSTRAINT "commitment_reschedules_changed" CHECK ("commitment_reschedules"."new_date" <> "commitment_reschedules"."original_date")
);
--> statement-breakpoint
ALTER TABLE "commitments" ADD COLUMN "trial_ends_on" date;--> statement-breakpoint
ALTER TABLE "commitments" ADD COLUMN "cancel_by" date;--> statement-breakpoint
ALTER TABLE "commitment_reschedules" ADD CONSTRAINT "commitment_reschedules_commitment_fk" FOREIGN KEY ("commitment_id","tenant_id") REFERENCES "public"."commitments"("id","tenant_id") ON DELETE cascade ON UPDATE no action;