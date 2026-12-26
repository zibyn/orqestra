-- Skills gain a stable identity independent of their name; existing Skills keep their files under skills/<name>/.
ALTER TABLE "skill" ADD COLUMN "id" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "skill" ADD CONSTRAINT "skill_id_unique" UNIQUE("id");--> statement-breakpoint
ALTER TABLE "skill" ADD COLUMN "object_prefix" text;--> statement-breakpoint
UPDATE "skill" SET "object_prefix" = 'skills/' || "name" || '/';--> statement-breakpoint
ALTER TABLE "skill_version" ADD COLUMN "skill_id" uuid;--> statement-breakpoint
UPDATE "skill_version" AS "v" SET "skill_id" = "s"."id" FROM "skill" AS "s" WHERE "s"."name" = "v"."skill_name";--> statement-breakpoint
ALTER TABLE "skill_version" ALTER COLUMN "skill_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "skill_version" ADD CONSTRAINT "skill_version_skill_id_skill_id_fk" FOREIGN KEY ("skill_id") REFERENCES "public"."skill"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- an api or worker of the old release writes versions by name only, so the database completes their Skill ID
CREATE FUNCTION skill_version_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
	IF NEW.skill_id IS NULL THEN
		SELECT id INTO NEW.skill_id FROM skill WHERE name = NEW.skill_name;
	END IF;
	RETURN NEW;
END
$$;--> statement-breakpoint
CREATE TRIGGER skill_version_identity BEFORE INSERT ON "skill_version" FOR EACH ROW EXECUTE FUNCTION skill_version_identity();
