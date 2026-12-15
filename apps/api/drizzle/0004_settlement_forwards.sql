CREATE TABLE "settlement_forwards" (
	"settlement_tx_hash" text PRIMARY KEY NOT NULL,
	"channel_id" text NOT NULL,
	"player_id" text NOT NULL,
	"amount" bigint NOT NULL,
	"to_address" text NOT NULL,
	"forward_tx_hash" text,
	"status" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "settlement_forwards" ADD CONSTRAINT "settlement_forwards_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;