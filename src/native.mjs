import {browser,Backup} from './platform.mjs'
export * from './platform.mjs'
import {CapacitorSQLite,SQLiteConnection} from '@capacitor-community/sqlite'
import {BookStore} from './storage.mjs'

import {cloudService} from './cloud.mjs'
import {browserStore} from './browser-store.mjs'
export {packBook,unpackBook,matchesPortable,fileLimit} from './portable.mjs'
export const serverOnly=false
export const service=browser?cloudService(location.origin):null
const sqlite=new SQLiteConnection(CapacitorSQLite)
const database='goldledger'
async function connect(){
  if(browser)return browserStore()
  const active=(await sqlite.checkConnectionsConsistency()).result && (await sqlite.isConnection(database,false)).result
  const db=active?await sqlite.retrieveConnection(database,false):await sqlite.createConnection(database,false,'no-encryption',1,false)
  if(!(await db.isDBOpen()).result)await db.open()
  const store=new BookStore(db)
  await store.init()
  return store
}
let connection
export function open(){return connection??=connect().catch(e=>{connection=null;throw e})}
async function closeForSnapshot(){
  const store=await open()
  const checkpoint=await store.db.query('PRAGMA wal_checkpoint(TRUNCATE)')
  if((checkpoint.values||[]).some(r=>Number(r.busy||0)!==0))throw Error('Database busy')
  await sqlite.closeConnection(database,false)
  connection=null
}
export async function saveBackup(){
  await closeForSnapshot()
  try{return await Backup.save()}finally{await open()}
}
export async function pickBackup(){return await Backup.pick()}
export async function discardBackup(){return await Backup.discard()}
export async function restoreBackup(validate){
  let activated=false
  await closeForSnapshot()
  try{
    await Backup.activate()
    activated=true
    await open()
    return await validate()
  }catch(e){
    if(activated){
      try{if((await sqlite.isConnection(database,false)).result){await sqlite.closeConnection(database,false)}connection=null;await Backup.rollback();await open()}
      catch(rollbackError){throw Error('恢复失败，自动回退未完成，请勿卸载：'+rollbackError.message)}
    }else await open()
    throw e
  }
}
