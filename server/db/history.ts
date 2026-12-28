import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import type { Client } from 'pg'
import { isDeepStrictEqual } from 'node:util'

export const versions = ['0001_baseline','0002_receipts','0003_access','0004_cancelled','0005_totals','0006_originals','0007_reporting','0008_workflow']
export function migration(name: string) {
  const text = readFileSync('prisma/migrations/'+name+'/migration.sql','utf8')
  if (/\b(?:REFERENCES|FOREIGN\s+KEY)\b/i.test(text.replace(/\/\*[\s\S]*?\*\//g,' ')))
    throw Error('迁移包含外键')
  return text
}

// Unknown migrations must be reviewed for compatibility with the lock strategy.
export function reviewMigrations() {
  const dirs=readdirSync('prisma/migrations',{withFileTypes:true}).filter(d=>d.isDirectory()).map(d=>d.name).sort()
  if (!isDeepStrictEqual(dirs,versions)) throw Error('发现未审核迁移')
  for (const name of versions) migration(name)
}

export async function history(client: Client, allowPrevious=false) {
  reviewMigrations()
  const {rows} = await client.query(`SELECT migration_name, checksum, finished_at FROM _prisma_migrations
    WHERE rolled_back_at IS NULL ORDER BY migration_name`)
  if ((rows.length!==versions.length && !(allowPrevious && rows.length>0 && rows.length<versions.length)) ||
      rows.some(({migration_name,checksum,finished_at},i)=>!finished_at || migration_name!==versions[i] ||
      createHash('sha256').update(migration(versions[i])).digest('hex')!==checksum))
    throw Error('数据库迁移版本不匹配')
  return rows.length
}
