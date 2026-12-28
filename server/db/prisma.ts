import { PrismaPg } from '@prisma/adapter-pg'
import { Pool, type PoolConfig } from 'pg'
import { Prisma, PrismaClient } from '../generated/client.js'

type QueryClient = Pick<Prisma.TransactionClient, '$queryRaw' | '$executeRaw' | 'entry'>
type Row = Record<string, unknown>

// Only the existing, fixed server SQL may supply the text. Bind every value,
// including binary originals, on the transaction client that acquired the locks.
function statements(client: QueryClient, facts=false, originals=false, snapshot=false, reporting=false, workflow=false) {
  async function rows(text: string, ...values: unknown[]): Promise<Row[]> {
    const parts = text.split('?')
    if (parts.length !== values.length + 1) throw Error('SQL 参数数量不符')
    const statement = Prisma.sql(parts, ...values)
    if (!/^\s*SELECT\b/i.test(text) && !/\bRETURNING\b/i.test(text)) {
      await client.$executeRaw(statement)
      return []
    }
    const result = await client.$queryRaw<Row[]>(statement)
    for (const row of result) {
      for (const [key, value] of Object.entries(row)) {
        if (value instanceof Uint8Array) row[key] = Buffer.from(value)
      }
    }
    return result
  }
  return Object.assign(rows, {
    facts, originals, snapshot, reporting, workflow,
    readEntries: () => client.entry.findMany({ select: { document: true }, orderBy: { seq: 'asc' } }),
  })
}

// Only used for snapshot queries. Locking a session revoked during the first
// statement can raise a serialization failure. Re-authorize on a fresh snapshot.
function concurrentChange(error:unknown) {
  if(!(error instanceof Prisma.PrismaClientKnownRequestError))return false
  const driver=error.meta?.driverAdapterError as {cause?:{originalCode?:string}}|undefined
  return error.code==='P2034'||error.code==='P2010'&&
    (error.meta?.code==='40001'||driver?.cause?.originalCode==='40001')
}

export async function prismaDatabase(options: PoolConfig, schema: string) {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema)) throw Error('数据库 schema 无效')
  const pool=new Pool({max:6,connectionTimeoutMillis:5000,...options,options:'-c search_path='+schema})
  let errors=0
  const adapter = new PrismaPg(pool, {
    schema,disposeExternalPool:true,onPoolError:()=>{errors++},onConnectionError:()=>{errors++},
  })
  const client = new PrismaClient({ adapter })
  const rows = statements(client)
  let access=false,cancellations=false,facts=false,originals=false
  try {
    const [current] = await rows(`SELECT current_schema() AS name,
      to_regclass('operator_access') IS NOT NULL AS access,
      to_regclass('cancelled_operations') IS NOT NULL AS cancellations,
      to_regclass('ledger_totals') IS NOT NULL AS facts,
      to_regclass('original_checks') IS NOT NULL AS originals,
      to_regclass('daily_facts') IS NOT NULL AS reporting,
      to_regclass('posting_policies') IS NOT NULL AS workflow`)
    access=current.access===true
    cancellations=current.cancellations===true
    facts=rows.facts=current.facts===true
    originals=rows.originals=current.originals===true
    rows.reporting=current.reporting===true
    rows.workflow=current.workflow===true
    if (current?.name !== schema) throw Error('数据库 schema 不一致')
    await client.companyBook.findUniqueOrThrow({ where: { id: 1 }, select: { revision: true } })
  } catch (error) {
    await client.$disconnect()
    throw error
  }
  return {
    online: true, workflow:rows.workflow, receipts: true, access, cancellations, facts, originals,
    poolState:()=>({open:pool.totalCount,idle:pool.idleCount,waiting:pool.waitingCount,errors}),
    rows,
    transaction<T>(work: (sql: ReturnType<typeof statements>) => Promise<T>) {
      return client.$transaction(tx => work(statements(tx,facts,originals,false,rows.reporting,rows.workflow)), { maxWait: 5000, timeout: 15000 })
    },
    async readTransaction<T>(work: (sql: ReturnType<typeof statements>) => Promise<T>) {
      const attempt=()=>client.$transaction(tx=>work(statements(tx,facts,originals,true,rows.reporting,rows.workflow)), {
        isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, maxWait:5000, timeout:15000,
      })
      try{return await attempt()}
      catch(error){
        if(!concurrentChange(error))throw error
        return attempt()
      }
    },
    close: () => client.$disconnect(),
  }
}
