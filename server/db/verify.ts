import type { Client } from 'pg'
import { isDeepStrictEqual } from 'node:util'
import { verifyWorkflow } from './workflow-audit.js'
import { reconcile } from './reconcile.js'

const baseline = ['company_book','entries','ledger_events','operators','originals','sessions']
const additions = [
  baseline, ['operation_receipts'],
  ['operator_access','device_sessions','device_invites','security_events'],
  ['cancelled_operations'],
  ['entry_facts','payment_facts','ledger_totals'], ['original_checks'], ['entry_terms','daily_facts'],
  ['posting_policies','posting_documents','posting_events'],
]
export function schemaTables(version: number) {
  if (!Number.isInteger(version) || version<1 || version>additions.length)
    throw Error('未知账表版本')
  return additions.slice(0,version).flat().sort()
}

const preserved = ['users','backups','invites','config','_prisma_migrations']

export async function checkReferences(client: Client, schema: string) {
  const foreignKeys = await client.query(`
    SELECT 1 FROM pg_constraint f
    JOIN pg_class a ON a.oid=f.conrelid
    JOIN pg_class b ON b.oid=f.confrelid
    WHERE f.contype='f' AND $1::regnamespace IN (a.relnamespace,b.relnamespace)
    LIMIT 1`, [schema])
  if (foreignKeys.rowCount) throw Error('禁止数据库外键')
}

// Compare a candidate with a clean installation on the same PostgreSQL server.
// Never infer compatibility just from the presence of six names.
async function structure(client: Client, schema: string, version: number) {
  const tables=schemaTables(version)
  const params = [schema,tables]
  const names = await client.query(`
    SELECT relname FROM pg_class WHERE relnamespace=$1::regnamespace
      AND relkind IN ('r','p','f','v','m') AND NOT (relname=ANY($2::text[]))
    ORDER BY relname COLLATE "C"`, [schema,preserved])
  if (!isDeepStrictEqual(names.rows.map(r=>r.relname),tables)) throw Error('未知或缺失的表')
  const columns = await client.query(`
    SELECT t.relname, t.relkind, t.relpersistence, t.relrowsecurity, t.relhasrules,
      a.attname, format_type(a.atttypid,a.atttypmod), a.attidentity, a.attgenerated,
      a.attnotnull, a.attcollation, pg_get_expr(d.adbin,d.adrelid) AS default_value
    FROM pg_class t JOIN pg_attribute a ON a.attrelid=t.oid
    LEFT JOIN pg_attrdef d ON d.adrelid=t.oid AND d.adnum=a.attnum
    WHERE t.relnamespace=$1::regnamespace AND t.relname=ANY($2::text[])
      AND a.attnum>0 AND NOT a.attisdropped
    ORDER BY t.relname COLLATE "C",a.attnum`,params)
  const constraints = await client.query(`
    SELECT t.relname,c.conname,c.convalidated,pg_get_constraintdef(c.oid)
    FROM pg_class t JOIN pg_constraint c ON c.conrelid=t.oid
    WHERE t.relnamespace=$1::regnamespace AND t.relname=ANY($2::text[])
    ORDER BY t.relname,c.conname`,params)
  const indexes = await client.query(`
    SELECT t.relname,i.indisunique,i.indisvalid,i.indisready,
      split_part(pg_get_indexdef(i.indexrelid),' USING ',2) AS definition
    FROM pg_class t JOIN pg_index i ON t.oid=i.indrelid
    WHERE t.relnamespace=$1::regnamespace AND t.relname=ANY($2::text[])
    ORDER BY t.relname,definition`,params)
  const triggers = await client.query(`
    SELECT 1 FROM pg_trigger g JOIN pg_class t ON t.oid=g.tgrelid
    WHERE t.relnamespace=$1::regnamespace AND t.relname=ANY($2::text[])
      AND NOT g.tgisinternal LIMIT 1`, params)
  if (triggers.rowCount) throw Error('存在未确认的触发器')
  return [columns.rows,constraints.rows,indexes.rows]
}

export async function verifyBaseline(client: Client, candidate: string, reference: string, baselineVersion: number|boolean=1) {
  const version=typeof baselineVersion==='boolean'?(baselineVersion?additions.length:1):baselineVersion
  if (candidate===reference || ![candidate,reference].every(s=>/^[a-z_][a-z0-9_]{0,62}$/.test(s)))
    throw Error('必须使用独立的基准 schema')
  await checkReferences(client,candidate)
  await checkReferences(client,reference)
  if (!isDeepStrictEqual(await structure(client,candidate,version),await structure(client,reference,version)))
    throw Error('账表结构不匹配')
  await verifyLedger(client,candidate,version)
}

export async function verifyLedger(client:Client,candidate:string,version:number) {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(candidate))throw Error('业务 schema 无效')
  schemaTables(version)
  const {rows} = await client.query(`
    SELECT b.id, b.entries, b.revision, b.directory, b.opening, b.balances,
      (SELECT count(*) FROM "${candidate}".entries)=b.entries AS valid_count,
      (SELECT count(*) FROM "${candidate}".ledger_events)=b.revision AS valid_history
    FROM "${candidate}".company_book b`)
  const [state] = rows
  if (rows.length!==1 || state.id!==1 || !state.valid_count || !state.valid_history ||
      !Array.isArray(state.directory?.names) || !Array.isArray(state.opening) ||
      !Array.isArray(state.balances) || state.opening.length!==state.directory.names.length ||
      state.balances.length!==state.opening.length ||
      ![...state.balances,...state.opening].every(Number.isSafeInteger))
    throw Error('账本初始行或版本不一致')
  if (version>=2) {
    const invalid = await client.query(`
      SELECT 1 FROM "${candidate}".operation_receipts r
      LEFT JOIN "${candidate}".ledger_events e ON e.revision=r.revision
      WHERE e.operator_id IS DISTINCT FROM r.operator_id OR r.request_hash !~ '^[0-9a-f]{64}$' OR
        (r.result IS NULL AND r.expires>now()) OR
        (r.result IS NOT NULL AND (r.result->>'revision')::int IS DISTINCT FROM r.revision)
      LIMIT 1`)
    if (invalid.rowCount) throw Error('回执与操作记录不一致')
  }
  if (version>=3) await verifyAccess(client,candidate)
  if (version>=4) {
    const conflict=await client.query(`
      SELECT 1 FROM "${candidate}".cancelled_operations c
      LEFT JOIN "${candidate}".operators o ON o.id=c.operator_id
      LEFT JOIN "${candidate}".operation_receipts r ON r.operation_id=c.operation_id
      WHERE o.id IS NULL OR r.operation_id IS NOT NULL OR c.revision>$1 LIMIT 1`,[state.revision])
    if(conflict.rowCount)throw Error('停止标记存在无效关联')
  }
  if(version>=5)await verifyTotals(client,candidate)
  if(version>=6){
    const invalid=await client.query(`
      SELECT 1 FROM "${candidate}".originals p FULL JOIN "${candidate}".original_checks c USING(asset)
      WHERE p.asset IS NULL OR c.asset IS NULL OR c.size IS DISTINCT FROM octet_length(p.payload)
        OR c.digest IS DISTINCT FROM sha256(p.payload)
      LIMIT 1`)
    if(invalid.rowCount)throw Error('凭证原图校验不一致')
  }
  if(version>=7)await verifyReporting(client,candidate)
  if(version>=8)await verifyWorkflow(client,candidate,state.revision)
  await verifyLinks(client,candidate)
  await reconcile(client,candidate,version,state)
  return {revision:state.revision as number,entries:state.entries as number}
}

// Read original metadata without loading binary payloads. Match attachments on
// both the document and its payments, including voided history.
async function verifyLinks(client: Client, schema: string) {
  const broken = await client.query(`
    WITH files AS (
      SELECT seq, f->>'asset' AS asset, (f->>'chars')::bigint AS chars
      FROM "${schema}".entries e,
      LATERAL jsonb_array_elements((e.document->'files') ||
        jsonb_path_query_array(e.document,'$.pays[*].files[*]')) f
    ), refs AS (
      SELECT seq,asset,chars,count(*) OVER (PARTITION BY asset) AS uses FROM files
    )
    SELECT 1 FROM refs r FULL JOIN "${schema}".originals p USING (seq,asset)
      WHERE r.uses IS DISTINCT FROM 1 OR p.asset IS NULL OR p.mime NOT IN ('image/jpeg','image/png','image/webp')
      OR octet_length(p.payload)<1 OR
      r.chars IS DISTINCT FROM length('data:'||p.mime||';base64,')+4*((octet_length(p.payload)+2)/3)
    UNION ALL
    SELECT 1 FROM "${schema}".operators o WHERE o.id<=0 OR length(o.username) NOT BETWEEN 1 AND 48
      OR octet_length(o.salt)<>16 OR octet_length(o.verifier)<>32
    UNION ALL
    SELECT 1 FROM "${schema}".sessions s LEFT JOIN "${schema}".operators o ON o.id=s.operator_id
      WHERE o.id IS NULL OR NOT o.enabled OR octet_length(s.digest)<>32
    UNION ALL
    SELECT 1 FROM "${schema}".ledger_events l
      LEFT JOIN "${schema}".operators o ON o.id=l.operator_id
      LEFT JOIN "${schema}".entries e ON e.reference=l.reference
      WHERE o.id IS NULL OR (l.reference IS NOT NULL AND e.seq IS NULL) OR l.revision<1
        OR l.revision>(SELECT revision FROM "${schema}".company_book)
    LIMIT 1`)
  if (broken.rowCount) throw Error('账本存在无效关联')
}

async function verifyAccess(client: Client, schema: string) {
  const broken=await client.query(`
    SELECT 1 FROM "${schema}".operators o
      FULL JOIN "${schema}".operator_access a ON a.operator_id=o.id
      WHERE o.id IS NULL OR a.operator_id IS NULL
    UNION ALL
    SELECT 1 FROM "${schema}".sessions s
      FULL JOIN "${schema}".device_sessions d USING(digest)
      WHERE d.id IS NULL OR s.operator_id IS NULL OR d.id<=0
        OR d.device NOT IN ('iOS','macOS','Android','Windows','Web','旧版')
        OR s.expires>d.created+interval '30 days'
    UNION ALL
    SELECT 1 FROM "${schema}".sessions s JOIN "${schema}".operator_access a USING(operator_id)
      WHERE a.paired GROUP BY s.operator_id HAVING count(*)>1
    UNION ALL
    SELECT 1 FROM "${schema}".device_invites i
      LEFT JOIN "${schema}".operators o ON i.operator_id=o.id
      LEFT JOIN "${schema}".operator_access a ON a.operator_id=i.operator_id
      LEFT JOIN "${schema}".operator_access b ON b.operator_id=i.issued_by
      LEFT JOIN "${schema}".operators m ON m.id=i.issued_by
      WHERE o.enabled IS NOT TRUE OR m.enabled IS NOT TRUE OR a.paired IS NOT TRUE OR b.role IS DISTINCT FROM 'owner'
        OR octet_length(i.digest)<>32
    UNION ALL
    SELECT 1 FROM "${schema}".security_events e
      LEFT JOIN "${schema}".operators a ON a.id=e.actor_id
      LEFT JOIN "${schema}".operators b ON b.id=e.subject_id
      WHERE (e.actor_id IS NOT NULL AND a.id IS NULL) OR (e.subject_id IS NOT NULL AND b.id IS NULL)
        OR (e.subject_id IS NULL AND e.action<>'recover')
        OR e.action NOT IN ('login','logout','password','reset','enable','disable','cancel','join','revoke','recover',
          'create.owner','create.viewer','create.editor','role.owner','role.viewer','role.editor','invite.viewer','invite.editor')
    LIMIT 1`)
  if (broken.rowCount) throw Error('设备授权存在无效关联')
}

// Compare the read model with the original JSON documents, including all
// payments on voided entries. This path never repairs data.
async function verifyTotals(client: Client,schema:string) {
  const missing=await client.query(`
    SELECT 1 FROM "${schema}".entries e FULL JOIN "${schema}".entry_facts f USING(seq)
    WHERE f.reference IS DISTINCT FROM e.reference OR
      f.kind IS DISTINCT FROM (document->>'t')::int OR
      f.source IS DISTINCT FROM (document->>'a')::int OR
      f.destination IS DISTINCT FROM (document->>'b')::int OR
      f.buyer IS DISTINCT FROM (document->>'buyer')::int OR
      f.day IS DISTINCT FROM document->>'d' OR f.note IS DISTINCT FROM document->>'note' OR
      f.weight IS DISTINCT FROM (document->>'w')::bigint OR
      f.total IS DISTINCT FROM (document->>'total')::bigint OR
      f.voided IS DISTINCT FROM ((document->>'voided') IS NOT NULL) OR
      f.paid IS DISTINCT FROM coalesce((SELECT sum((p->>'amount')::bigint)
        FROM jsonb_array_elements(document->'pays') p),0)
    LIMIT 1`)
  if(missing.rowCount)throw Error('流水查询明细不一致')
  const payments=await client.query(`
    SELECT 1 FROM (
      SELECT e.seq,n-1 AS line,left(payment->>'time',10) AS day,(payment->>'amount')::bigint AS amount
      FROM "${schema}".entries e,
        LATERAL jsonb_array_elements(e.document->'pays') WITH ORDINALITY AS p(payment,n)
    ) m FULL JOIN "${schema}".payment_facts f USING(seq,line)
    WHERE m.seq IS NULL OR f.seq IS NULL OR f.day IS DISTINCT FROM m.day OR f.amount IS DISTINCT FROM m.amount
    LIMIT 1`)
  if(payments.rowCount)throw Error('收付款明细不一致')
  const totals=await client.query(`
    SELECT 1 FROM "${schema}".ledger_totals t JOIN "${schema}".company_book b USING(id,revision,entries)
    CROSS JOIN (
      SELECT coalesce(sum(total-paid) FILTER(WHERE kind=5),0) AS incoming,
        coalesce(sum(total-paid) FILTER(WHERE kind=0 AND total>paid),0) AS outgoing,
        coalesce(sum(paid-total) FILTER(WHERE kind=0 AND total<paid),0) AS excess,
        count(*) FILTER(WHERE kind=0 AND total IS NULL) AS unpriced
      FROM "${schema}".entry_facts WHERE NOT voided
    ) proof WHERE t.due_in=proof.incoming AND t.due_out=proof.outgoing AND t.overpaid=proof.excess
      AND t.unpriced=proof.unpriced`)
  if(totals.rowCount!==1)throw Error('账本重算收付款不一致')
}

async function verifyReporting(client: Client, schema: string){
  const missing=await client.query(`
    SELECT 1 FROM (SELECT seq,lower(reference)||lower(note) AS body FROM "${schema}".entry_facts) e
    FULL JOIN "${schema}".entry_terms s USING(seq)
    WHERE e.seq IS NULL OR s.seq IS NULL OR s.terms IS DISTINCT FROM (
      string_to_array(e.body,NULL) || ARRAY(SELECT substr(e.body,n,3)
        FROM generate_series(1,length(e.body)-2) n ORDER BY n))
    LIMIT 1`)
  if(missing.rowCount)throw Error('流水搜索索引与原文不符')
  // Recompute the projection from independently verified lines. A payment
  // contributes on its own day, even if there was no sale on that date.
  const totals=await client.query(`
    WITH lines AS (
      SELECT day,kind,NOT voided AS valid,voided,kind=0 AND total IS NULL AND NOT voided AS unpriced,
        CASE WHEN NOT voided THEN weight END AS weight,CASE WHEN NOT voided THEN total END AS amount,
        0::bigint AS settled
      FROM "${schema}".entry_facts
      UNION ALL
      SELECT p.day,e.kind,false,false,false,NULL,NULL,CASE WHEN NOT e.voided THEN p.amount END
      FROM "${schema}".payment_facts p JOIN "${schema}".entry_facts e USING(seq)
    ), expected AS (
      SELECT day,kind,count(*) FILTER(WHERE valid) AS n,count(*) FILTER(WHERE voided) AS v,
        count(*) FILTER(WHERE unpriced) AS u,coalesce(sum(weight),0) AS w,
        coalesce(sum(amount),0) AS a,coalesce(sum(settled),0) AS s FROM lines GROUP BY day,kind
    ) SELECT 1 FROM expected x FULL JOIN "${schema}".daily_facts d USING(day,kind)
      WHERE x.day IS NULL OR d.day IS NULL OR
        (x.n,x.v,x.u,x.w,x.a,x.s) IS DISTINCT FROM (d.valid_count,d.void_count,d.unpriced,d.weight,d.amount,d.settled)
      LIMIT 1`)
  if(totals.rowCount)throw Error('按日重算业务或收付款不一致')
}
