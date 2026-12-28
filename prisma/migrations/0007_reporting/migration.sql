BEGIN;
-- The deployer holds a write lock on all prior tables on a second connection.
-- All indexes in this migration therefore belong to new, independent tables.
CREATE TABLE daily_facts (
  day text NOT NULL,
  kind integer NOT NULL CHECK(kind BETWEEN 0 AND 6),
  valid_count integer NOT NULL CHECK(valid_count>=0),
  void_count integer NOT NULL CHECK(void_count>=0),
  unpriced integer NOT NULL CHECK(unpriced BETWEEN 0 AND valid_count),
  weight numeric(26,0) NOT NULL CHECK(weight>=0),
  amount numeric(26,0) NOT NULL CHECK(amount>=0),
  settled numeric(26,0) NOT NULL CHECK(settled>=0),
  PRIMARY KEY(day,kind)
);

INSERT INTO daily_facts(day,kind,valid_count,void_count,unpriced,weight,amount,settled)
  SELECT day,kind,count(*) FILTER(WHERE NOT voided),count(*) FILTER(WHERE voided),
    count(*) FILTER(WHERE NOT voided AND kind=0 AND total IS NULL),
    coalesce(sum(weight) FILTER(WHERE NOT voided),0),
    coalesce(sum(total) FILTER(WHERE NOT voided),0),0
  FROM entry_facts GROUP BY day,kind;
INSERT INTO daily_facts(day,kind,valid_count,void_count,unpriced,weight,amount,settled)
  SELECT p.day,e.kind,0,0,0,0,0,coalesce(sum(p.amount) FILTER(WHERE NOT e.voided),0)
    FROM payment_facts p JOIN entry_facts e USING(seq) GROUP BY p.day,e.kind
  ON CONFLICT(day,kind) DO UPDATE SET settled=excluded.settled;

CREATE TABLE entry_terms (
  seq integer PRIMARY KEY,
  terms text[] NOT NULL
);
-- Characters support short queries. Overlapping triples can narrow long
-- document numbers made up of frequent digits. Always recheck exact text.
INSERT INTO entry_terms(seq,terms)
  SELECT seq,string_to_array(body,NULL) || ARRAY(
    SELECT substr(body,n,3) FROM generate_series(1,length(body)-2) n ORDER BY n)
  FROM (SELECT seq,lower(reference)||lower(note) AS body FROM entry_facts) e;
CREATE INDEX terms_search ON entry_terms USING GIN (terms);
COMMIT;
