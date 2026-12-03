DO $$ BEGIN
 CREATE TYPE "public"."account_holder_relationship" AS ENUM('spouse', 'significant_other', 'parent', 'guardian', 'family_member', 'other');
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "client_account_holders" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "deleted_at" timestamp with time zone,
  "practice_id" uuid NOT NULL,
  "client_id" uuid NOT NULL,
  "first_name" varchar(128) NOT NULL,
  "last_name" varchar(128) NOT NULL,
  "email" varchar(255),
  "phone" varchar(32),
  "relationship" "account_holder_relationship" DEFAULT 'other' NOT NULL,
  "can_access_portal" boolean DEFAULT false NOT NULL,
  "notes" text
);--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "client_account_holders" ADD CONSTRAINT "client_account_holders_practice_id_practices_id_fk" FOREIGN KEY ("practice_id") REFERENCES "public"."practices"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "client_account_holders" ADD CONSTRAINT "client_account_holders_client_id_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."clients"("id") ON DELETE no action ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "client_account_holders_client_idx" ON "client_account_holders" USING btree ("client_id","deleted_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "client_account_holders_practice_idx" ON "client_account_holders" USING btree ("practice_id","deleted_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "client_account_holders_email_idx" ON "client_account_holders" USING btree ("email");
