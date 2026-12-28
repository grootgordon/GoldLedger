BEGIN;
CREATE TABLE operators (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  username text NOT NULL UNIQUE, salt bytea NOT NULL, verifier bytea NOT NULL,
  enabled boolean NOT NULL DEFAULT true
);
CREATE TABLE sessions (
  digest bytea PRIMARY KEY, operator_id integer NOT NULL, expires timestamptz NOT NULL
);
CREATE INDEX session_owner ON sessions(operator_id);
CREATE TABLE company_book (
  id integer PRIMARY KEY CHECK(id=1), revision integer NOT NULL DEFAULT 0,
  entries integer NOT NULL DEFAULT 0, directory jsonb NOT NULL,
  opening jsonb NOT NULL DEFAULT '[]', balances jsonb NOT NULL DEFAULT '[]'
);
INSERT INTO company_book(id,directory) VALUES (1,
  '{"names":[],"profiles":[],"links":[],"labels":[],"archived":[],"log":[],"legacyBuyers":[]}');
CREATE TABLE entries (
  seq integer PRIMARY KEY, reference text NOT NULL UNIQUE, document jsonb NOT NULL
);
CREATE TABLE originals (
  asset text PRIMARY KEY, seq integer NOT NULL, mime text NOT NULL, payload bytea NOT NULL
);
CREATE TABLE ledger_events (
  revision integer PRIMARY KEY, operator_id integer NOT NULL, action text NOT NULL,
  recorded timestamptz NOT NULL DEFAULT now(), reference text
);
COMMIT;
