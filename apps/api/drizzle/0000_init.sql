CREATE TABLE "auth_nonces" (
	"nonce" text PRIMARY KEY NOT NULL,
	"purpose" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "budgets" (
	"player_id" text NOT NULL,
	"day" text NOT NULL,
	"spent" bigint DEFAULT 0 NOT NULL,
	"alerted_50" boolean DEFAULT false NOT NULL,
	"alerted_90" boolean DEFAULT false NOT NULL,
	"alerted_100" boolean DEFAULT false NOT NULL,
	CONSTRAINT "budgets_player_id_day_pk" PRIMARY KEY("player_id","day")
);
--> statement-breakpoint
CREATE TABLE "builds" (
	"id" text PRIMARY KEY NOT NULL,
	"game_id" text NOT NULL,
	"path" text NOT NULL,
	"sha256" text NOT NULL,
	"bytes" bigint NOT NULL,
	"files" integer NOT NULL,
	"entry" text NOT NULL,
	"external_hosts" jsonb NOT NULL,
	"warnings" jsonb NOT NULL,
	"shim_version" text,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "credit_grants" (
	"id" serial PRIMARY KEY NOT NULL,
	"player_id" text NOT NULL,
	"game_id" text NOT NULL,
	"kind" text NOT NULL,
	"day" text NOT NULL,
	"minute" integer,
	"session_id" text,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "developer_tokens" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"developer_id" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "developers" (
	"id" text PRIMARY KEY NOT NULL,
	"ckb_lock_hash" text NOT NULL,
	"ckb_address" text NOT NULL,
	"name" text,
	"payout_mode" text DEFAULT 'pilot_account' NOT NULL,
	"node_pubkey" text,
	"node_rpc_url" text,
	"node_token" text,
	"hub_channel_id" text,
	"node_online" boolean DEFAULT true NOT NULL,
	"node_checked_at" timestamp with time zone,
	"liquidity_low" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "developers_ckb_lock_hash_unique" UNIQUE("ckb_lock_hash")
);
--> statement-breakpoint
CREATE TABLE "exit_answers" (
	"id" serial PRIMARY KEY NOT NULL,
	"game_id" text NOT NULL,
	"arm" text NOT NULL,
	"session_id" text,
	"stress" integer,
	"fair_cents_per_minute" text,
	"comment" text,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "funnel_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"visitor_id" text NOT NULL,
	"game_id" text NOT NULL,
	"arm" text NOT NULL,
	"stage" text NOT NULL,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "games" (
	"id" text PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"developer_id" text NOT NULL,
	"title" text NOT NULL,
	"blurb" text DEFAULT '' NOT NULL,
	"author_credit" text NOT NULL,
	"licence_spdx" text NOT NULL,
	"source_url" text,
	"permission" text NOT NULL,
	"permission_statement" text NOT NULL,
	"cover_url" text,
	"price_shannons" bigint NOT NULL,
	"median_minutes" integer NOT NULL,
	"free_minutes" integer NOT NULL,
	"minutes_to_own" integer NOT NULL,
	"paid_minutes" integer NOT NULL,
	"rate_shannons" bigint NOT NULL,
	"idle_timeout_s" integer NOT NULL,
	"price_version" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"active_build_id" text,
	"entry_path" text DEFAULT 'index.html' NOT NULL,
	"delisted_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "games_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "invoices" (
	"payment_hash" text PRIMARY KEY NOT NULL,
	"player_id" text NOT NULL,
	"game_id" text NOT NULL,
	"developer_id" text NOT NULL,
	"minute_index" integer NOT NULL,
	"session_id" text NOT NULL,
	"route" text NOT NULL,
	"node_rpc_url" text,
	"invoice_address" text,
	"paid_index" integer NOT NULL,
	"charge" bigint NOT NULL,
	"invoice_amount" bigint NOT NULL,
	"fee" bigint NOT NULL,
	"total" bigint NOT NULL,
	"developer_share" bigint NOT NULL,
	"ownd_fee" bigint NOT NULL,
	"hub_fee_ppm" integer NOT NULL,
	"hop_hints" jsonb NOT NULL,
	"max_fee_rate" text NOT NULL,
	"evidence" jsonb NOT NULL,
	"evidence_hash" text NOT NULL,
	"status" text NOT NULL,
	"failure" text,
	"paid_source" text,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"paid_at" timestamp with time zone,
	"arrived_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "licences" (
	"id" text PRIMARY KEY NOT NULL,
	"player_id" text NOT NULL,
	"game_id" text NOT NULL,
	"content" text NOT NULL,
	"signature" text NOT NULL,
	"price_version" integer NOT NULL,
	"last_payment_hash" text,
	"total_paid" bigint NOT NULL,
	"status" text NOT NULL,
	"tx_hash" text,
	"spore_id" text,
	"confirm_requested_at" timestamp with time zone,
	"failure" text,
	"created_at" timestamp with time zone NOT NULL,
	"confirmed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "minutes" (
	"id" serial PRIMARY KEY NOT NULL,
	"player_id" text NOT NULL,
	"game_id" text NOT NULL,
	"minute_index" integer NOT NULL,
	"session_id" text NOT NULL,
	"kind" text NOT NULL,
	"payment_hash" text,
	"charge" bigint DEFAULT 0 NOT NULL,
	"amount" bigint DEFAULT 0 NOT NULL,
	"fee" bigint DEFAULT 0 NOT NULL,
	"status" text NOT NULL,
	"level" integer,
	"paid_at" timestamp with time zone,
	"arrived_at" timestamp with time zone,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "minutes_payment_hash_unique" UNIQUE("payment_hash")
);
--> statement-breakpoint
CREATE TABLE "notices" (
	"id" serial PRIMARY KEY NOT NULL,
	"player_id" text NOT NULL,
	"kind" text NOT NULL,
	"message" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"delivered_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "payouts" (
	"id" serial PRIMARY KEY NOT NULL,
	"developer_id" text NOT NULL,
	"game_id" text NOT NULL,
	"payment_hash" text NOT NULL,
	"amount" bigint NOT NULL,
	"status" text NOT NULL,
	"keysend_hash" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "payouts_payment_hash_unique" UNIQUE("payment_hash")
);
--> statement-breakpoint
CREATE TABLE "player_tokens" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"player_id" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "players" (
	"id" text PRIMARY KEY NOT NULL,
	"ckb_address" text NOT NULL,
	"ckb_lock_hash" text NOT NULL,
	"node_pubkey" text NOT NULL,
	"passkey_credential_id" text,
	"prf_salt" text,
	"encrypted_backup" text,
	"daily_budget" bigint NOT NULL,
	"adult_confirmed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "players_ckb_lock_hash_unique" UNIQUE("ckb_lock_hash")
);
--> statement-breakpoint
CREATE TABLE "progress" (
	"player_id" text NOT NULL,
	"game_id" text NOT NULL,
	"visitor_id" text,
	"arm" text,
	"active_ms" bigint DEFAULT 0 NOT NULL,
	"max_level" integer,
	"plan_price_shannons" bigint NOT NULL,
	"plan_median_minutes" integer NOT NULL,
	"plan_free_minutes" integer NOT NULL,
	"plan_paid_minutes" integer NOT NULL,
	"cap_shannons" bigint NOT NULL,
	"price_version" integer NOT NULL,
	"locked_at" timestamp with time zone,
	"paid_minutes" integer DEFAULT 0 NOT NULL,
	"paid_shannons" bigint DEFAULT 0 NOT NULL,
	"spent_shannons" bigint DEFAULT 0 NOT NULL,
	"fee_shannons" bigint DEFAULT 0 NOT NULL,
	"credits_available" integer DEFAULT 0 NOT NULL,
	"credits_used" integer DEFAULT 0 NOT NULL,
	"owned_at" timestamp with time zone,
	"owned_via" text,
	"crash_notice_minute" integer,
	"price_drop_notice" boolean DEFAULT false NOT NULL,
	"sessions_count" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "progress_player_id_game_id_pk" PRIMARY KEY("player_id","game_id")
);
--> statement-breakpoint
CREATE TABLE "reports" (
	"id" serial PRIMARY KEY NOT NULL,
	"player_id" text NOT NULL,
	"game_id" text NOT NULL,
	"session_id" text,
	"reason" text NOT NULL,
	"credit_granted" boolean NOT NULL,
	"created_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"player_id" text NOT NULL,
	"game_id" text NOT NULL,
	"device_id" text NOT NULL,
	"arm" text NOT NULL,
	"metered" boolean NOT NULL,
	"stream_ticket_hash" text NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"end_reason" text,
	"start_active_ms" bigint NOT NULL,
	"active_ms" bigint NOT NULL,
	"last_heartbeat_at" timestamp with time zone NOT NULL,
	"last_minute" integer DEFAULT 0 NOT NULL,
	"last_input_at" timestamp with time zone,
	"last_paused" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"level" integer
);
--> statement-breakpoint
CREATE TABLE "sponsor_grants" (
	"id" serial PRIMARY KEY NOT NULL,
	"player_id" text NOT NULL,
	"ip_hash" text NOT NULL,
	"day" text NOT NULL,
	"amount" bigint NOT NULL,
	"status" text NOT NULL,
	"tx_hash" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "sponsor_grants_player_id_unique" UNIQUE("player_id")
);
--> statement-breakpoint
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "builds" ADD CONSTRAINT "builds_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_grants" ADD CONSTRAINT "credit_grants_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "credit_grants" ADD CONSTRAINT "credit_grants_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "developer_tokens" ADD CONSTRAINT "developer_tokens_developer_id_developers_id_fk" FOREIGN KEY ("developer_id") REFERENCES "public"."developers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "exit_answers" ADD CONSTRAINT "exit_answers_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "funnel_events" ADD CONSTRAINT "funnel_events_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "games" ADD CONSTRAINT "games_developer_id_developers_id_fk" FOREIGN KEY ("developer_id") REFERENCES "public"."developers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_developer_id_developers_id_fk" FOREIGN KEY ("developer_id") REFERENCES "public"."developers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "licences" ADD CONSTRAINT "licences_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "licences" ADD CONSTRAINT "licences_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "minutes" ADD CONSTRAINT "minutes_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "minutes" ADD CONSTRAINT "minutes_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notices" ADD CONSTRAINT "notices_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_developer_id_developers_id_fk" FOREIGN KEY ("developer_id") REFERENCES "public"."developers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "player_tokens" ADD CONSTRAINT "player_tokens_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "progress" ADD CONSTRAINT "progress_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "progress" ADD CONSTRAINT "progress_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reports" ADD CONSTRAINT "reports_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sponsor_grants" ADD CONSTRAINT "sponsor_grants_player_id_players_id_fk" FOREIGN KEY ("player_id") REFERENCES "public"."players"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "builds_game" ON "builds" USING btree ("game_id");--> statement-breakpoint
CREATE INDEX "credit_grants_daily" ON "credit_grants" USING btree ("player_id","game_id","kind","day");--> statement-breakpoint
CREATE INDEX "developer_tokens_developer" ON "developer_tokens" USING btree ("developer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "funnel_once" ON "funnel_events" USING btree ("visitor_id","game_id","stage");--> statement-breakpoint
CREATE INDEX "funnel_game" ON "funnel_events" USING btree ("game_id");--> statement-breakpoint
CREATE INDEX "games_developer" ON "games" USING btree ("developer_id");--> statement-breakpoint
CREATE INDEX "games_status" ON "games" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "invoices_one_live_per_minute" ON "invoices" USING btree ("player_id","game_id","minute_index") WHERE status in ('creating', 'invoiced', 'inflight', 'failed');--> statement-breakpoint
CREATE INDEX "invoices_to_poll" ON "invoices" USING btree ("status","created_at") WHERE status in ('creating', 'invoiced', 'inflight', 'failed', 'abandoned') or (status = 'paid' and arrived_at is null);--> statement-breakpoint
CREATE INDEX "invoices_game_status" ON "invoices" USING btree ("game_id","status");--> statement-breakpoint
CREATE INDEX "invoices_player_created" ON "invoices" USING btree ("player_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "licences_player_game" ON "licences" USING btree ("player_id","game_id");--> statement-breakpoint
CREATE INDEX "licences_status" ON "licences" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "minutes_player_game_minute" ON "minutes" USING btree ("player_id","game_id","minute_index");--> statement-breakpoint
CREATE INDEX "minutes_game_status" ON "minutes" USING btree ("game_id","status");--> statement-breakpoint
CREATE INDEX "notices_undelivered" ON "notices" USING btree ("player_id") WHERE delivered_at is null;--> statement-breakpoint
CREATE INDEX "payouts_status" ON "payouts" USING btree ("status");--> statement-breakpoint
CREATE INDEX "payouts_game" ON "payouts" USING btree ("game_id");--> statement-breakpoint
CREATE INDEX "player_tokens_player" ON "player_tokens" USING btree ("player_id");--> statement-breakpoint
CREATE INDEX "progress_game" ON "progress" USING btree ("game_id");--> statement-breakpoint
CREATE INDEX "reports_game_created" ON "reports" USING btree ("game_id","created_at");--> statement-breakpoint
CREATE INDEX "sessions_open_player" ON "sessions" USING btree ("player_id") WHERE ended_at is null;--> statement-breakpoint
CREATE INDEX "sessions_open_heartbeat" ON "sessions" USING btree ("last_heartbeat_at") WHERE ended_at is null;--> statement-breakpoint
CREATE INDEX "sessions_game" ON "sessions" USING btree ("game_id");--> statement-breakpoint
CREATE INDEX "sponsor_day_ip" ON "sponsor_grants" USING btree ("day","ip_hash");