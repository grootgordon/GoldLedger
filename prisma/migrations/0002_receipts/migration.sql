BEGIN;
CREATE TABLE operation_receipts (
  operation_id text PRIMARY KEY CHECK (operation_id ~ '^[a-f0-9]{32}$'),
  operator_id integer NOT NULL,
  request_hash text NOT NULL,
  revision integer NOT NULL UNIQUE,
  result jsonb,
  expires timestamptz NOT NULL DEFAULT (now() + interval '30 days')
);
CREATE INDEX receipt_expiry ON operation_receipts(expires);
COMMIT;
