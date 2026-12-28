BEGIN;
CREATE TABLE original_checks (
  asset text PRIMARY KEY,
  size integer NOT NULL CHECK(size > 0),
  digest bytea NOT NULL CHECK(octet_length(digest)=32)
);
INSERT INTO original_checks(asset,size,digest)
  SELECT asset,octet_length(payload),sha256(payload) FROM originals;
COMMIT;
