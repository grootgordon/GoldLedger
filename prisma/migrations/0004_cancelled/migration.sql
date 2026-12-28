BEGIN;
CREATE TABLE cancelled_operations (
  operation_id text PRIMARY KEY CHECK (operation_id ~ '^[a-f0-9]{32}$'),
  operator_id integer NOT NULL,
  revision integer NOT NULL CHECK (revision >= 0),
  cancelled timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX cancelled_owner ON cancelled_operations(operator_id);
COMMIT;
