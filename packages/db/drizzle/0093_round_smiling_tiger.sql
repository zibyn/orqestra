-- Versions belong to a Skill by its stable ID; the old by-name FK and writer trigger go.
ALTER TABLE "skill_version" DROP CONSTRAINT "skill_version_skill_name_number_unique";--> statement-breakpoint
ALTER TABLE "skill_version" DROP CONSTRAINT "skill_version_skill_name_skill_name_fk";--> statement-breakpoint
DROP TRIGGER "skill_version_identity" ON "skill_version";--> statement-breakpoint
DROP FUNCTION "skill_version_identity"();--> statement-breakpoint
ALTER TABLE "skill_version" DROP COLUMN "skill_name";--> statement-breakpoint
ALTER TABLE "skill_version" ADD CONSTRAINT "skill_version_skill_id_number_unique" UNIQUE("skill_id","number");--> statement-breakpoint
-- A Skill's stable ID becomes its identity; its name is unique within its owner's scope (platform Skills have no owner).
ALTER TABLE "skill_version" DROP CONSTRAINT "skill_version_skill_id_skill_id_fk";--> statement-breakpoint
ALTER TABLE "skill" DROP CONSTRAINT "skill_pkey";--> statement-breakpoint
ALTER TABLE "skill" DROP CONSTRAINT "skill_id_unique";--> statement-breakpoint
ALTER TABLE "skill" ADD PRIMARY KEY ("id");--> statement-breakpoint
ALTER TABLE "skill" ADD COLUMN "owner_id" text;--> statement-breakpoint
ALTER TABLE "skill" ADD CONSTRAINT "skill_owner_name_unique" UNIQUE NULLS NOT DISTINCT("owner_id","name");--> statement-breakpoint
ALTER TABLE "skill_version" ADD CONSTRAINT "skill_version_skill_id_skill_id_fk" FOREIGN KEY ("skill_id") REFERENCES "public"."skill"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Convert every Agent Definition to the canonical Tool Policy. Existing Tool Policies (including personal: true) stay
-- untouched; a legacy definition gets personal: false unless this is a proven fresh install, whose default general
-- Agent enables it. Legacy Skill names resolve to platform Skill IDs; missing names stay out so a later same-named
-- Skill is never authorized.
DO $$
DECLARE
	r record;
	d jsonb;
	builtin jsonb;
	mcp jsonb;
	skills jsonb;
	item record;
	t text;
	skill_id uuid;
	fresh boolean;
BEGIN
	fresh := coalesce(current_setting('orqestra.fresh_install', true), '') = 'on';
	FOR r IN SELECT id, definition FROM agent LOOP
		d := r.definition;
		IF jsonb_typeof(d) <> 'object' THEN
			RAISE EXCEPTION 'Agent % has a non-object definition', r.id;
		END IF;
		IF d ? 'toolPolicy' THEN
			IF d ? 'tools' OR d ? 'skills' THEN
				RAISE EXCEPTION 'Agent % mixes toolPolicy with legacy tools or skills', r.id;
			END IF;
			CONTINUE;
		END IF;
		IF d ? 'tools' THEN
			IF jsonb_typeof(d->'tools') <> 'array' THEN
				RAISE EXCEPTION 'Agent % has non-array tools', r.id;
			END IF;
			builtin := '[]'::jsonb;
			mcp := '[]'::jsonb;
			FOR item IN SELECT value AS entry FROM jsonb_array_elements(d->'tools') LOOP
				IF jsonb_typeof(item.entry) <> 'string' THEN
					RAISE EXCEPTION 'Agent % has a non-string tool', r.id;
				END IF;
				t := item.entry #>> '{}';
				IF t LIKE 'mcp:%' THEN
					mcp := mcp || jsonb_build_array(substr(t, 5));
				ELSE
					builtin := builtin || jsonb_build_array(t);
				END IF;
			END LOOP;
		ELSE
			builtin := '"all"'::jsonb;
			mcp := '"all"'::jsonb;
		END IF;
		IF d ? 'skills' THEN
			IF jsonb_typeof(d->'skills') <> 'array' THEN
				RAISE EXCEPTION 'Agent % has non-array skills', r.id;
			END IF;
			skills := '[]'::jsonb;
			FOR item IN SELECT value AS entry FROM jsonb_array_elements(d->'skills') LOOP
				IF jsonb_typeof(item.entry) <> 'string' THEN
					RAISE EXCEPTION 'Agent % has a non-string skill', r.id;
				END IF;
				t := item.entry #>> '{}';
				SELECT id INTO skill_id FROM skill WHERE owner_id IS NULL AND name = t;
				IF FOUND THEN
					skills := skills || jsonb_build_array(skill_id);
				END IF;
			END LOOP;
		ELSE
			skills := '[]'::jsonb;
		END IF;
		d := d - 'tools' - 'skills';
		d := jsonb_set(d, '{toolPolicy}', jsonb_build_object(
			'builtin', builtin,
			'mcp', mcp,
			'skills', skills,
			'personal', to_jsonb(r.id = 'general' AND fresh)
		));
		UPDATE agent SET definition = d WHERE id = r.id;
	END LOOP;
END
$$;--> statement-breakpoint
-- Workspace Skill subsets held Skill names before 04; convert them to stable platform Skill IDs. A valid UUID is
-- already an ID (kept even when its Skill is gone, so a same-named replacement never takes over); a name resolves to
-- the current platform Skill of that name or, if gone, stays out.
DO $$
DECLARE
	r record;
	entry jsonb;
	t text;
	mapped jsonb;
	id_match uuid;
	name_match uuid;
BEGIN
	FOR r IN SELECT workspace_id, agent_id, allowed_skill_ids
	         FROM workspace_agent_config WHERE allowed_skill_ids IS NOT NULL LOOP
		IF jsonb_typeof(r.allowed_skill_ids) <> 'array' THEN
			RAISE EXCEPTION 'Workspace % Agent % has non-array allowed_skill_ids', r.workspace_id, r.agent_id;
		END IF;
		mapped := '[]'::jsonb;
		FOR entry IN SELECT value FROM jsonb_array_elements(r.allowed_skill_ids) LOOP
			IF jsonb_typeof(entry) <> 'string' THEN
				RAISE EXCEPTION 'Workspace % Agent % has a non-string Skill selection', r.workspace_id, r.agent_id;
			END IF;
			t := entry #>> '{}';
			id_match := NULL;
			name_match := NULL;
			IF t ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
				SELECT id INTO id_match FROM skill WHERE owner_id IS NULL AND id = t::uuid;
			END IF;
			SELECT id INTO name_match FROM skill WHERE owner_id IS NULL AND name = t;
			IF id_match IS NOT NULL AND name_match IS NOT NULL AND id_match <> name_match THEN
				RAISE EXCEPTION 'Workspace % Agent % has ambiguous Skill reference %', r.workspace_id, r.agent_id, t;
			ELSIF id_match IS NOT NULL THEN
				mapped := mapped || jsonb_build_array(id_match::text);
			ELSIF name_match IS NOT NULL THEN
				mapped := mapped || jsonb_build_array(name_match::text);
			ELSIF t ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
				mapped := mapped || jsonb_build_array(lower(t));
			END IF;
		END LOOP;
		IF jsonb_array_length(mapped) > 0 THEN
			mapped := (
				SELECT coalesce(jsonb_agg(DISTINCT x ORDER BY x), '[]'::jsonb)
				FROM jsonb_array_elements_text(mapped) AS x
			);
		END IF;
		UPDATE workspace_agent_config SET allowed_skill_ids = mapped
		WHERE workspace_id = r.workspace_id AND agent_id = r.agent_id;
	END LOOP;
END
$$;
