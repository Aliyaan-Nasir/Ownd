CREATE TABLE "channel_recoveries" (
	"channel_id" text PRIMARY KEY NOT NULL,
	"player_id" text NOT NULL,
	"amount" bigint NOT NULL,
	"requested_at" timestamp with time zone NOT NULL,
	"closed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "channel_recoveries" ADD CONSTRAINT "channel_recoveries_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;