BEGIN;

CREATE TABLE posting_policies (
  operator_id integer PRIMARY KEY CHECK (operator_id>0),
  mode text NOT NULL CHECK (mode IN ('direct','review','approval'))
);

-- A submitted document is independent of any later ledger number.
-- Its immutable command contains no attachments or session data.
CREATE TABLE posting_documents (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  operation_id text NOT NULL UNIQUE CHECK (operation_id ~ '^[0-9a-f]{32}$'),
  operator_id integer NOT NULL CHECK (operator_id>0),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  mode text NOT NULL,
  state text NOT NULL,
  command jsonb NOT NULL,
  submitted timestamptz NOT NULL DEFAULT clock_timestamp(),
  received_revision integer NOT NULL CHECK (received_revision>=0),
  revision integer UNIQUE CHECK (revision>received_revision),
  reference text,
  CHECK (jsonb_typeof(command)='object' AND command->>'action' IN ('create','payment')
    AND command->>'operationId'=operation_id AND jsonb_typeof(command->'scope')='object'
    AND octet_length(command::text)<=16384),
  CHECK ((mode='direct' AND state='posted') OR
         (mode='review' AND state IN ('reviewing','reviewed')) OR
         (mode='approval' AND state IN ('pending','approved','rejected','withdrawn'))),
  CHECK ((revision IS NULL)=(state IN ('pending','rejected','withdrawn'))),
  CHECK (revision IS NULL OR reference IS NOT NULL)
);
CREATE INDEX posting_member ON posting_documents(operator_id,id DESC);
CREATE INDEX posting_work ON posting_documents(state,id DESC);

-- A policy change or decision is a separate, idempotent and append-only action.
CREATE TABLE posting_events (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  operation_id text NOT NULL UNIQUE CHECK (operation_id ~ '^[0-9a-f]{32}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  actor_id integer NOT NULL CHECK (actor_id>0),
  member_id integer NOT NULL CHECK (member_id>0),
  action text NOT NULL CHECK (action IN ('policy','approve','review','reject','withdraw')),
  document_id integer UNIQUE,
  mode text NOT NULL CHECK (mode IN ('direct','review','approval')),
  previous text CHECK (previous IN ('direct','review','approval')),
  reason text,
  recorded timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((action='policy')=(document_id IS NULL)),
  CHECK ((action='policy')=(previous IS NOT NULL)),
  CHECK ((action='withdraw')=(actor_id=member_id)),
  CHECK ((action='reject')=(reason IS NOT NULL)),
  CHECK (reason IS NULL OR length(trim(reason)) BETWEEN 1 AND 200)
);
CREATE INDEX posting_history ON posting_events(member_id,id DESC);
COMMIT;
