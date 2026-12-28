BEGIN;
-- Keep all per-document and aggregate amounts in the exact integer range of clients.

CREATE TABLE entry_facts (
  seq integer PRIMARY KEY,
  reference text NOT NULL UNIQUE,
  kind integer NOT NULL CHECK(kind BETWEEN 0 AND 6),
  source integer NOT NULL,
  destination integer NOT NULL,
  buyer integer,
  day text NOT NULL,
  note text NOT NULL,
  weight bigint NOT NULL CHECK(weight BETWEEN 1 AND 99999999000),
  total bigint CHECK(total BETWEEN 1 AND 99999999900),
  paid bigint NOT NULL CHECK(paid BETWEEN 0 AND ((1::bigint << 53) - 1)),
  voided boolean NOT NULL,
  CHECK(kind<>5 OR (total IS NOT NULL AND paid<=total))
);
INSERT INTO entry_facts(seq,reference,kind,source,destination,buyer,day,note,weight,total,paid,voided)
  SELECT seq,reference,(document->>'t')::int,(document->>'a')::int,(document->>'b')::int,
    (document->>'buyer')::int,document->>'d',document->>'note',(document->>'w')::bigint,
    (document->>'total')::bigint,
    coalesce((SELECT sum((p->>'amount')::bigint) FROM jsonb_array_elements(document->'pays') p),0),
    (document->>'voided') IS NOT NULL
  FROM entries;
CREATE INDEX facts_by_date ON entry_facts(day,seq);
CREATE INDEX facts_by_kind ON entry_facts(kind,seq);
CREATE INDEX facts_by_source ON entry_facts(source,seq);
CREATE INDEX facts_by_destination ON entry_facts(destination,seq);
CREATE INDEX facts_by_buyer ON entry_facts(buyer,seq);

CREATE TABLE payment_facts (
  seq integer NOT NULL,
  line integer NOT NULL CHECK(line>=0),
  day text NOT NULL,
  amount bigint NOT NULL CHECK(amount BETWEEN 1 AND 99999999900),
  PRIMARY KEY (seq,line)
);
INSERT INTO payment_facts(seq,line,day,amount)
  SELECT e.seq,n-1,left(payment->>'time',10),(payment->>'amount')::bigint
    FROM entries e, LATERAL jsonb_array_elements(e.document->'pays') WITH ORDINALITY AS p(payment,n);
CREATE INDEX payments_by_date ON payment_facts(day,seq);

CREATE TABLE ledger_totals (
  id integer PRIMARY KEY CHECK(id=1),
  revision integer NOT NULL,
  entries integer NOT NULL,
  due_in bigint NOT NULL CHECK(due_in BETWEEN 0 AND ((1::bigint << 53) - 1)),
  due_out bigint NOT NULL CHECK(due_out BETWEEN 0 AND ((1::bigint << 53) - 1)),
  overpaid bigint NOT NULL CHECK(overpaid BETWEEN 0 AND ((1::bigint << 53) - 1)),
  unpriced integer NOT NULL CHECK(unpriced>=0)
);
INSERT INTO ledger_totals(id,revision,entries,due_in,due_out,overpaid,unpriced)
  SELECT id,revision,entries,totals.* FROM company_book
  CROSS JOIN (
    SELECT coalesce(sum(greatest(0,total-paid)) FILTER(WHERE kind=5),0),
      coalesce(sum(greatest(0,total-paid)) FILTER(WHERE kind=0),0),
      coalesce(sum(greatest(0,paid-total)) FILTER(WHERE kind=0),0),
      count(*) FILTER(WHERE kind=0 AND total IS NULL)
    FROM entry_facts WHERE NOT voided
  ) totals;
COMMIT;
