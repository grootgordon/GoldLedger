import { Client, type PoolConfig } from 'pg'
import { history } from './history.js'
import { checkReferences } from './verify.js'
import { prismaDatabase } from './prisma.js'
import { verifyRuntime } from './runtime.js'

// The pilot never initializes a database. Deployment uses a separate credential.
export async function openPilot(options: PoolConfig, schema: string, production=false) {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) throw Error('数据库 schema 无效')
  const client = new Client({...options, connectionTimeoutMillis:5000, options:'-c search_path='+schema})
  await client.connect()
  try {
    const current = await client.query('SELECT current_schema() AS name,current_user AS actor')
    if (current.rows[0].name !== schema) throw Error('数据库 schema 不一致')
    if(production)await verifyRuntime(client,current.rows[0].actor,schema)
    await checkReferences(client,schema)
    await history(client)
    await client.query('SELECT operation_id,operator_id,revision,result,request_hash,expires FROM operation_receipts LIMIT 0')
    const missing=await client.query(`
      SELECT 1 FROM (VALUES
        ('operators','SELECT,INSERT'), ('sessions','SELECT,INSERT,DELETE'),
        ('company_book','SELECT'), ('entries','SELECT,INSERT'),
        ('originals','SELECT,INSERT'), ('original_checks','SELECT,INSERT'), ('ledger_events','SELECT,INSERT'),
        ('operation_receipts','SELECT,INSERT'), ('operator_access','SELECT,INSERT'),
        ('device_sessions','SELECT,INSERT,DELETE'), ('device_invites','SELECT,INSERT,DELETE'),
        ('security_events','SELECT,INSERT'), ('cancelled_operations','SELECT,INSERT'),
        ('posting_policies','SELECT,INSERT'), ('posting_documents','SELECT,INSERT'), ('posting_events','SELECT,INSERT'),
        ('entry_facts','SELECT,INSERT'), ('payment_facts','SELECT,INSERT'),
        ('ledger_totals','SELECT'), ('entry_terms','SELECT,INSERT'), ('daily_facts','SELECT,INSERT')
      ) AS required(tbl,privs), LATERAL unnest(string_to_array(privs,',')) AS p(priv)
      WHERE NOT has_table_privilege(current_user,tbl,priv) LIMIT 1`)
    if (missing.rowCount) throw Error('缺少业务表运行权限')
    const cols=await client.query(`
      SELECT 1 FROM (VALUES
        ('operators','salt,verifier,enabled'),('sessions','expires'),
        ('company_book','revision,entries,directory,opening,balances'),('entries','document'),
        ('operator_access','role'),('entry_facts','paid,voided'),
        ('ledger_totals','revision,entries,due_in,due_out,overpaid,unpriced'),
        ('posting_policies','mode'),('posting_documents','state,revision,reference'),
        ('daily_facts','valid_count,void_count,unpriced,weight,amount,settled')
      ) AS required(tbl,cols), LATERAL unnest(string_to_array(cols,',')) AS p(col)
      WHERE NOT has_column_privilege(current_user,tbl,col,'UPDATE') LIMIT 1`)
    if(cols.rowCount)throw Error('缺少必要的列更新权限')
    await client.query(`SELECT a.operator_id,a.role,a.paired,d.id,d.digest,d.created,d.device,
      i.digest,i.operator_id,i.issued_by,i.expires,e.id,e.actor_id,e.subject_id,e.action,e.recorded
      FROM operator_access a,device_sessions d,device_invites i,security_events e WHERE false`)
    await client.query('SELECT operation_id,operator_id,revision,cancelled FROM cancelled_operations LIMIT 0')
    await client.query('SELECT asset,size,digest FROM original_checks LIMIT 0')
    await client.query('SELECT id,operation_id,operator_id,request_hash,mode,state,command,submitted,received_revision,revision,reference FROM posting_documents LIMIT 0')
    await client.query('SELECT id,operation_id,actor_id,member_id,request_hash,mode,previous,document_id,action,reason,recorded FROM posting_events LIMIT 0')
    await client.query('SELECT operator_id,mode FROM posting_policies LIMIT 0')
    await client.query('SELECT seq,terms FROM entry_terms LIMIT 0')
    await client.query('SELECT day,kind,valid_count,void_count,unpriced,weight,amount,settled FROM daily_facts LIMIT 0')
    const totals=await client.query(`SELECT t.due_in,t.due_out,t.unpriced,t.overpaid
      FROM ledger_totals t JOIN company_book b USING(id,revision,entries) WHERE t.id=1`)
    if(totals.rowCount!==1)throw Error('全账汇总版本不符')
    await client.query(`SELECT f.seq,f.reference,f.kind,f.source,f.destination,f.buyer,f.day,f.note,f.weight,
      f.total,f.paid,f.voided,p.seq,p.line,p.day,p.amount FROM entry_facts f,payment_facts p WHERE false`)
    // Check row-lock privileges without acquiring any session or book rows.
    await client.query('SELECT 1 FROM operators o JOIN sessions s ON o.id=s.operator_id LIMIT 0 FOR SHARE')
    await client.query('SELECT 1 FROM company_book LIMIT 0 FOR UPDATE')
    await client.query(`
      SELECT o.id,o.username,o.salt,o.verifier,o.enabled,s.digest,s.operator_id,s.expires,
        b.id,b.revision,b.entries,b.directory,b.opening,b.balances,e.seq,e.reference,e.document,
        p.asset,p.seq,p.mime,p.payload,l.revision,l.operator_id,l.action,l.recorded,l.reference
      FROM operators o,sessions s,company_book b,entries e,originals p,ledger_events l WHERE false`)
  } finally {
    await client.end()
  }
  return prismaDatabase(options,schema)
}
