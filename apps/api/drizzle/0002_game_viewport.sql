ALTER TABLE "games" ADD COLUMN "viewport_width" integer;--> statement-breakpoint
ALTER TABLE "games" ADD COLUMN "viewport_height" integer;--> statement-breakpoint
ALTER TABLE "games" ADD CONSTRAINT "games_viewport_pair" CHECK (("games"."viewport_width" is null) = ("games"."viewport_height" is null));--> statement-breakpoint
UPDATE "games" SET "viewport_width" = 820, "viewport_height" = 816 WHERE "id" = 'gm_seed_cube-composer' AND "viewport_width" IS NULL;--> statement-breakpoint
UPDATE "games" SET "viewport_width" = 1240, "viewport_height" = 500 WHERE "id" = 'gm_seed_elevator-saga' AND "viewport_width" IS NULL;
