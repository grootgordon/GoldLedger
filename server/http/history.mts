import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http'
import { performance } from 'node:perf_hooks'

type Query={method:'GET',url:string,headers:IncomingHttpHeaders}
type Read=(query:Query,readBody:()=>Promise<never>)=>Promise<Record<string,unknown>>
const invalid=():never=>{throw Object.assign(Error('全账读取中断'),{status:503})}

async function transmit(res:ServerResponse,part:string) {
  if(res.destroyed||res.writableEnded)invalid()
  if(res.write(part))return
  await new Promise<void>((resolve,reject)=>{
    function done() {
      res.off('close',interrupted)
      res.off('error',interrupted)
      res.off('drain',drained)
    }
    function interrupted(){done();reject(Error('接收已中断'))}
    function drained(){done();resolve()}
    res.once('close',interrupted)
    res.once('error',interrupted)
    res.once('drain',drained)
    if(res.destroyed)interrupted()
  })
}

// Compatibility with the original all-rows reader. Reauthorize each page and
// hold neither a book lock nor a DB connection while the network drains.
// A stale, truncated or revoked read never terminates as valid JSON.
export async function writeHistory(req:IncomingMessage,res:ServerResponse,read:Read) {
  const end=performance.now()+120000
  const query=(url:string)=>read({method:'GET',url,headers:req.headers},async()=>invalid())
  const {revision,opening,balances,directory,username,entries}=await query('/api/ledger/summary')
  if(typeof entries!=='number'||!Number.isSafeInteger(entries)||entries<0||
    typeof revision!=='number'||!Number.isSafeInteger(revision)||revision<0||
    !Array.isArray(opening)||!Array.isArray(balances)||!directory||typeof username!=='string')return invalid()
  const prefix=JSON.stringify({revision,opening,balances,directory,username}).slice(0,-1)+',"rows":['
  res.setHeader('Content-Type','application/json')
  if(!entries)return res.end(prefix+']}')
  for(let from=0;from<entries;from+=250){
    if(res.destroyed||performance.now()>end)invalid()
    const before=Math.min(from+250,entries),limit=before-from
    const page=await query('/api/ledger/page/'+revision+'/'+before+'/'+limit)
    if(page.revision!==revision||page.entries!==entries||page.before!==from||
      !Array.isArray(page.rows)||page.rows.length!==limit)return invalid()
    await transmit(res,(from?',':prefix)+JSON.stringify(page.rows).slice(1,-1))
  }
  res.end(']}')
}
