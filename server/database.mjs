import {ledgerSchema} from './ledger.mjs'
import {DatabaseSync} from 'node:sqlite'
import pg from 'pg'

// The legacy, single-process SQLite service still opens existing backup accounts.
export function sqliteDatabase(path){
  const db=new DatabaseSync(path)
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY,auth BLOB NOT NULL UNIQUE,active INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE IF NOT EXISTS backups(id INTEGER PRIMARY KEY AUTOINCREMENT,owner INTEGER NOT NULL,created TEXT NOT NULL,payload BLOB NOT NULL);
    CREATE INDEX IF NOT EXISTS by_owner ON backups(owner,id);
    CREATE TABLE IF NOT EXISTS invites(digest BLOB PRIMARY KEY,expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS config(id INTEGER PRIMARY KEY CHECK(id=1),content TEXT NOT NULL);`)
  if(!db.prepare('PRAGMA table_info(users)').all().some(c=>c.name==='joined')){
    db.exec('ALTER TABLE users ADD COLUMN joined TEXT')
  }
  // Hold the connection through COMMIT, including across awaits in the callback.
  let tail=Promise.resolve()
  function enqueue(work){
    const result=tail.then(work)
    tail=result.catch(()=>{})
    return result
  }
  const rows=(sql,...args)=>db.prepare(sql).all(...args)
  return {
    rows:(...args)=>enqueue(()=>rows(...args)),
    transaction:work=>enqueue(async()=>{
      db.exec('BEGIN IMMEDIATE')
      try{
        const result=await work(rows)
        db.exec('COMMIT')
        return result
      }catch(e){db.exec('ROLLBACK');throw e}
    }),
    close:()=>db.close()
  }
}

function postgresRows(connection){
  return async(sql,...params)=>{
    let index=0
    const query=sql.replace(/\?/g,()=>'$'+(++index))
    return (await connection.query(query,params)).rows
  }
}

export async function postgresDatabase(options,{legacy=false}={}){
  const pool=new pg.Pool({max:6,connectionTimeoutMillis:5000,...options})
  let receipts=false,access=false,cancellations=false,facts=false,originals=false,reporting=false,workflow=false
  pool.on('error',()=>console.error('数据库连接中断'))
  try{
    // Leave earlier backup accounts intact during upgrades.
    await pool.query(!legacy?ledgerSchema:`
      CREATE TABLE IF NOT EXISTS users(
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,auth bytea NOT NULL UNIQUE,
        active integer NOT NULL DEFAULT 1 CHECK(active IN (0,1)),joined text NOT NULL,
        revision integer NOT NULL DEFAULT 0,ledger bytea,
        CHECK((revision=0 AND ledger IS NULL) OR (revision>0 AND ledger IS NOT NULL)));
      CREATE TABLE IF NOT EXISTS backups(
        id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,owner integer NOT NULL,
        created text NOT NULL,payload bytea NOT NULL);
      CREATE INDEX IF NOT EXISTS by_owner ON backups(owner,id);
      CREATE TABLE IF NOT EXISTS invites(digest bytea PRIMARY KEY,expires bigint NOT NULL);
      CREATE TABLE IF NOT EXISTS config(id integer PRIMARY KEY CHECK(id=1),content text NOT NULL);`)
    if(!legacy){
      const {rows}=await pool.query(`SELECT to_regclass('operation_receipts') IS NOT NULL AS receipts,
        to_regclass('operator_access') IS NOT NULL AS access, to_regclass('cancelled_operations') IS NOT NULL AS cancellations,
        to_regclass('ledger_totals') IS NOT NULL AS facts,to_regclass('original_checks') IS NOT NULL AS originals,
        to_regclass('daily_facts') IS NOT NULL AS reporting,
        to_regclass('posting_policies') IS NOT NULL AS workflow`)
      receipts=rows[0].receipts;access=rows[0].access;cancellations=rows[0].cancellations;facts=rows[0].facts
      originals=rows[0].originals
      reporting=rows[0].reporting
      workflow=rows[0].workflow
    }
  }catch(e){await pool.end();throw e}
  return {
    online:true,legacy,workflow,receipts,access,cancellations,facts,originals,
    rows:Object.assign(postgresRows(pool),{facts,originals,reporting,workflow}),
    async transaction(work){
      const client=await pool.connect()
      try{
        await client.query('BEGIN')
        const result=await work(Object.assign(postgresRows(client),{facts,originals,reporting,workflow}))
        await client.query('COMMIT')
        return result
      }catch(e){await client.query('ROLLBACK');throw e}
      finally{client.release()}
    },
    close:()=>pool.end()
  }
}
