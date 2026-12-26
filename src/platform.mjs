import {Capacitor,registerPlugin} from '@capacitor/core'
import {App} from '@capacitor/app'
import {pinyin} from 'pinyin-pro'
export const browser=!Capacitor.isNativePlatform()
export const android=Capacitor.getPlatform()==='android'
export const desktop=__DESKTOP__
export const Backup=registerPlugin('GoldBackup')
const Filesystem=registerPlugin('Filesystem')
const datePicker=registerPlugin('GoldDatePicker')
export const pickDate=Capacitor.getPlatform()==='android'&&Capacitor.isPluginAvailable('GoldDatePicker')
  ? options=>datePicker.pick(options) : null
if(Capacitor.getPlatform()==='android'){
  App.addListener('backButton',()=>{
    if(!window.handleLedgerBack?.()) App.minimizeApp()
  })
}

export function supplierKeys(name){const clean=s=>s.toLowerCase().replace(/\s/g,'');const full=clean(pinyin(name,{toneType:'none'}));const initial=clean(pinyin(name,{pattern:'first',toneType:'none'}));return {full,initial,group:/^[a-z]/i.test(full)?full[0].toUpperCase():'#'}}

export {makeReport} from './reports.mjs'
export function savePortable(bytes){
  const name='GoldLedger-'+new Date().toISOString().replace(/[:.]/g,'-')+'.goldbook'
  return saveFile({name,bytes},false)
}
export function saveReport(file){return saveFile(file,true)}
async function saveFile({name,bytes},report){
  const type=({'xlsx':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','csv':'text/csv;charset=utf-8','zip':'application/zip'})[name.split('.').pop()]||'application/octet-stream'
  if(desktop){
    const chunks=[]
    for(let i=0;i<bytes.length;i+=49152)chunks.push(btoa(String.fromCharCode(...bytes.subarray(i,i+49152))))
    const result=await window.go.main.Files.Save(name,chunks.join(''))
    if(result==='cancel')throw new DOMException('取消','AbortError')
    if(result!=='saved')throw Error('保存文件失败')
    return {verified:true}
  }
  if(browser){
    const link=document.createElement('a')
    link.href=URL.createObjectURL(new Blob([bytes],{type}))
    link.download=name
    link.click()
    setTimeout(()=>URL.revokeObjectURL(link.href),60000)
    return
  }
  const {Share}=await import('@capacitor/share')
  const target={path:android&&report?'goldledger-report.tmp':name,directory:'CACHE'}
  try{
    for(let i=0;i<bytes.length;i+=49152){
      const data=btoa(String.fromCharCode(...bytes.subarray(i,i+49152)))
      if(i)await Filesystem.appendFile({...target,data})
      else await Filesystem.writeFile({...target,data})
    }
    if(android&&report)return await Backup.saveReport({name,type:type.split(';')[0]})
    const {uri}=await Filesystem.getUri(target)
    await Share.share({files:[uri],title:report?'导出流水':'保存黄金账户便携备份'})
  }finally{
    if(report)await Filesystem.deleteFile(target).catch(()=>{})
  }
}

const choices=registerPlugin('GoldChoices')
export const choose=!browser&&Capacitor.isPluginAvailable('GoldChoices')?options=>choices.show(options):null
