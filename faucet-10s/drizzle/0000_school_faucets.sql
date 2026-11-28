CREATE TABLE faucet_state (
  id TEXT PRIMARY KEY NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0,
  data TEXT NOT NULL
);
--> statement-breakpoint
CREATE TABLE faucet_history (
  faucet_id TEXT NOT NULL,
  id TEXT NOT NULL,
  opened_at INTEGER NOT NULL,
  ended_at INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  reason TEXT NOT NULL,
  source TEXT NOT NULL,
  PRIMARY KEY (faucet_id, id)
);
--> statement-breakpoint
CREATE INDEX faucet_history_ended ON faucet_history (ended_at DESC);
