ALTER TABLE "sandbox_provider" ADD COLUMN "script_template" text;--> statement-breakpoint
ALTER TABLE "skill" ADD COLUMN "scripts_enabled" boolean DEFAULT true NOT NULL;