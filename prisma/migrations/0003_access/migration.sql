BEGIN;

CREATE TABLE operator_access (
  operator_id integer PRIMARY KEY,
  role text NOT NULL CHECK (role IN ('owner','legacy','editor','viewer')),
  paired boolean NOT NULL DEFAULT false,
  CHECK (NOT paired OR role IN ('editor','viewer'))
);
INSERT INTO operator_access(operator_id,role) SELECT id,'legacy' FROM operators;

CREATE TABLE device_sessions (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  digest bytea NOT NULL UNIQUE,
  device text NOT NULL,
  created timestamptz NOT NULL DEFAULT now()
);
INSERT INTO device_sessions(digest,device,created)
  SELECT digest,'旧版',expires - interval '30 days' FROM sessions;

CREATE TABLE device_invites (
  digest bytea PRIMARY KEY,
  operator_id integer NOT NULL UNIQUE,
  issued_by integer NOT NULL,
  expires timestamptz NOT NULL DEFAULT (now() + interval '5 minutes'),
  CHECK (issued_by <> operator_id)
);
CREATE INDEX invite_issuer ON device_invites(issued_by);

CREATE TABLE security_events (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id integer,
  subject_id integer,
  action text NOT NULL,
  recorded timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX security_subject ON security_events(subject_id,id);
COMMIT;
