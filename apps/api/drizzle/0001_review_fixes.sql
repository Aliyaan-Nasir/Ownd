DROP INDEX "invoices_to_poll";--> statement-breakpoint
ALTER TABLE "credit_grants" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "credit_grants" ADD COLUMN "used_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "credit_grants" ADD COLUMN "used_minute" integer;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "poll_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "next_poll_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "reports" ADD COLUMN "counts" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "credit_grants_unused" ON "credit_grants" USING btree ("player_id","game_id") WHERE used_at is null;--> statement-breakpoint
CREATE INDEX "players_passkey_credential" ON "players" USING btree ("passkey_credential_id") WHERE passkey_credential_id is not null;--> statement-breakpoint
CREATE INDEX "invoices_to_poll" ON "invoices" USING btree ("next_poll_at","created_at") WHERE status in ('creating', 'invoiced', 'inflight', 'failed', 'abandoned', 'unknown') or (status = 'paid' and arrived_at is null);--> statement-breakpoint
INSERT INTO "credit_grants" ("player_id", "game_id", "kind", "day", "created_at", "expires_at")
SELECT p."player_id", p."game_id", 'migrated', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD'), now(), (date_trunc('day', now() AT TIME ZONE 'UTC') + interval '1 day') AT TIME ZONE 'UTC'
FROM "progress" p, generate_series(1, p."credits_available") WHERE p."credits_available" > 0;--> statement-breakpoint
ALTER TABLE "progress" DROP COLUMN "credits_available";