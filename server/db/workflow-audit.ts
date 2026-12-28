import type {Client} from 'pg'

function ensure(value:unknown):asserts value {
  if(!value)throw Error('业务单据、授权方式或处理记录不一致')
}

// Must run in the same read-only snapshot as the full ledger reconciliation.
// Resolve the program's relative imports from the built server, without
// fetching any document or executable outside the existing installation.
export async function verifyWorkflow(db:Client,schema:string,revision:number){
  ensure(/^[a-z_][a-z0-9_]{0,62}$/.test(schema))
  const ns='"'+schema+'".'
  const invalid=await db.query(`
    WITH policies AS (
      SELECT member_id,mode,previous,
        row_number() OVER (PARTITION BY member_id ORDER BY id DESC) AS position,
        lag(mode,1,'direct') OVER (PARTITION BY member_id ORDER BY id) AS earlier
      FROM ${ns}posting_events WHERE action='policy'
    )
    SELECT 1 FROM policies WHERE earlier<>previous OR previous=mode
    UNION ALL
    SELECT 1 FROM ${ns}posting_policies p
      FULL JOIN (SELECT * FROM policies WHERE position=1) h ON h.member_id=p.operator_id
      LEFT JOIN ${ns}operators u ON u.id=p.operator_id WHERE p.mode IS DISTINCT FROM h.mode OR u.id IS NULL
    UNION ALL
    SELECT 1 FROM ${ns}posting_events e
      LEFT JOIN ${ns}operators a ON a.id=e.actor_id
      LEFT JOIN ${ns}operators m ON m.id=e.member_id
      LEFT JOIN ${ns}posting_documents d ON d.id=e.document_id
      LEFT JOIN ${ns}cancelled_operations c ON c.operation_id=e.operation_id
      LEFT JOIN ${ns}operation_receipts r ON r.operation_id=e.operation_id
      LEFT JOIN ${ns}posting_documents q ON q.operation_id=e.operation_id
      WHERE a.id IS NULL OR m.id IS NULL OR c.operation_id IS NOT NULL OR
        r.operation_id IS NOT NULL OR q.id IS NOT NULL OR
        (e.action<>'policy' AND (d.id IS NULL OR e.mode<>d.mode OR e.member_id<>d.operator_id))
    UNION ALL
    SELECT 1 FROM ${ns}posting_documents d
      LEFT JOIN ${ns}operators m ON m.id=d.operator_id
      LEFT JOIN ${ns}posting_events h ON h.document_id=d.id
      LEFT JOIN ${ns}operation_receipts r ON r.operation_id=d.operation_id
      LEFT JOIN ${ns}ledger_events l ON l.revision=d.revision
      LEFT JOIN ${ns}cancelled_operations c ON c.operation_id=d.operation_id
      LEFT JOIN ${ns}entries x ON x.reference=d.reference
      WHERE m.id IS NULL OR c.operation_id IS NOT NULL OR d.received_revision>$1 OR
        d.command->>'operationId' IS DISTINCT FROM d.operation_id OR
        (d.reference IS NOT NULL AND x.seq IS NULL) OR
        (d.command->>'action'='payment' AND (d.reference IS NULL OR d.reference IS DISTINCT FROM d.command->>'reference')) OR
        (d.command->>'action'='create' AND d.revision IS NULL AND d.reference IS NOT NULL) OR
        h.action IS DISTINCT FROM (CASE d.state WHEN 'approved' THEN 'approve' WHEN 'rejected' THEN 'reject'
          WHEN 'withdrawn' THEN 'withdraw' WHEN 'reviewed' THEN 'review' END) OR
        d.revision IS DISTINCT FROM r.revision OR
        (d.revision IS NOT NULL AND (r.operator_id<>d.operator_id OR r.request_hash<>d.request_hash OR
          l.operator_id IS DISTINCT FROM d.operator_id OR l.reference IS DISTINCT FROM d.reference OR
          l.action IS DISTINCT FROM d.command->>'action' OR
          (d.mode<>'approval' AND d.revision<>d.received_revision+1) OR
          (r.result IS NOT NULL AND (r.result->>'operationId' IS DISTINCT FROM d.operation_id OR
            (d.mode='direct' AND (r.result->>'documentNumber' IS DISTINCT FROM d.id::text OR r.result->'ticket' IS NOT NULL)) OR
            (d.mode<>'direct' AND (r.result->'ticket'->>'number' IS DISTINCT FROM d.id::text OR
              r.result->'ticket'->>'mode' IS DISTINCT FROM d.mode OR
              r.result->'ticket'->>'state' IS DISTINCT FROM CASE d.mode WHEN 'review' THEN 'reviewing' ELSE 'approved' END))))))
    UNION ALL
    SELECT 1 FROM ${ns}operation_receipts r LEFT JOIN ${ns}posting_documents d ON d.operation_id=r.operation_id
      WHERE (r.result->'ticket' IS NOT NULL OR r.result->'documentNumber' IS NOT NULL) AND d.id IS NULL
    LIMIT 1`,[revision])
  ensure(!invalid.rowCount)
  const {prepare}=await import('./protocol.mjs')
  const {checkDocument}=await import('./workflow.mjs')
  // Page through the original inputs. Equality of two stored digests cannot
  // establish that either still describes the approved amounts.
  for(const table of ['posting_documents','posting_events']){
    let last=0
    for(;;){
      const {rows}=await db.query('SELECT * FROM '+ns+table+' WHERE id>$1 ORDER BY id LIMIT 500',[last])
      if(!rows.length)break
      for(const row of rows){
        const command=table==='posting_documents'?row.command:{
          operationId:row.operation_id,action:row.action,
          ...(row.action==='policy'?{member:row.member_id,previous:row.previous,mode:row.mode}:{number:row.document_id}),
          ...(row.reason==null?{}:{reason:row.reason})
        }
        try{
          if(table==='posting_documents')checkDocument(command,row.mode)
          const operation=prepare(command,true)
          ensure(operation&&operation.id===row.operation_id&&operation.hash===row.request_hash)
        }catch{throw Error('业务单据或处理记录与原请求不一致')}
        last=row.id
      }
    }
  }
}
