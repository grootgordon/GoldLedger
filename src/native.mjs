import {Capacitor,registerPlugin} from '@capacitor/core'
import {App} from '@capacitor/app'
import {CapacitorSQLite,SQLiteConnection} from '@capacitor-community/sqlite'
import {pinyin} from 'pinyin-pro'
import {BookStore} from './storage.mjs'

const sqlite=new SQLiteConnection(CapacitorSQLite)
const database='goldledger'
const Backup=registerPlugin('GoldBackup')
const datePicker=registerPlugin('GoldDatePicker')
export const pickDate=Capacitor.getPlatform()==='android'&&Capacitor.isPluginAvailable('GoldDatePicker')
  ? options=>datePicker.pick(options) : null
async function connect(){
  if(!Capacitor.isNativePlatform())throw Error('native platform required')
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
if(Capacitor.getPlatform()==='android'){
  App.addListener('backButton',()=>{
    if(!window.handleLedgerBack?.()) App.minimizeApp()
  })
}

export function supplierKeys(name){const clean=s=>s.toLowerCase().replace(/\s/g,'');const full=clean(pinyin(name,{toneType:'none'}));const initial=clean(pinyin(name,{pattern:'first',toneType:'none'}));return {full,initial,group:/^[a-z]/i.test(full)?full[0].toUpperCase():'#'}}
