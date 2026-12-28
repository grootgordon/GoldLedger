import type { IncomingMessage,ServerResponse } from 'node:http'
import { performance,monitorEventLoopDelay } from 'node:perf_hooks'

type Row=Record<string,unknown>
export type Database={
  rows:(text:string,...values:unknown[])=>Promise<Row[]>
  close:()=>Promise<void>
  poolState:()=>{open:number,idle:number,waiting:number,errors:number}
}
type Counter={total:number,time:number,slow:number,buckets:number[]}
const thresholds=[0.025,0.05,0.1,0.3,0.8,1,2,5,15,60]
function category(req:IncomingMessage) {
  const path=req.url??''
  if(path==='/readyz'||path==='/livez'||path==='/metrics')return 'health'
  if(path==='/api/ledger')return req.method==='POST'?'write':'history'
  if(path==='/api/ledger/summary')return 'summary'
  if(path==='/api/revision')return 'revision'
  if(path.startsWith('/api/originals/'))return 'original'
  if(path.startsWith('/api/operations/'))return 'receipt'
  if(path.startsWith('/api/admin/')||path.startsWith('/admin'))return 'admin'
  if(path==='/api/workflow'||path.startsWith('/api/workflow/'))return req.method==='POST'?'write':'search'
  if(path==='/api/search')return 'search'
  if(path==='/api/report')return 'report'
  if(path==='/api/export')return 'export'
  if(path==='/api/login'||path==='/api/join')return 'login'
  return path.startsWith('/api/')?'other':'static'
}

// Predefined route groups only. Never use a URL, header, device, username,
// operation ID, error message or data from a document as a metric label.
export function observe(database:Database) {
  const counters=new Map<string,Counter>()
  const codes=new Map<string,number>()
  let checking:Promise<boolean>|null=null
  let cached=false,last=-Infinity,active=0
  const delay=monitorEventLoopDelay({resolution:20})
  delay.enable()
  function record(req:IncomingMessage,res:ServerResponse){
    const tag=category(req)
    const start=performance.now()
    active++
    res.once('close',()=>{
      active--
      const seconds=(performance.now()-start)/1000
      const status=res.writableFinished?Math.floor(res.statusCode/100)+'xx':'aborted'
      const key='route="'+tag+'",status="'+status+'"'
      codes.set(key,(codes.get(key)??0)+1)
      const item=counters.get(tag)??{total:0,time:0,slow:0,buckets:thresholds.map(()=>0)}
      item.total++
      item.time+=seconds
      if(seconds>0.3)item.slow++
      for(const [i,upper] of thresholds.entries())if(seconds<=upper)item.buckets[i]++
      counters.set(tag,item)
    })
  }
  async function bounded<T>(pending:Promise<T>,fallback:T) {
    let timer:NodeJS.Timeout|undefined
    const deadline=new Promise<T>(resolve=>{timer=setTimeout(()=>resolve(fallback),1800)})
    try{return await Promise.race([pending,deadline])}
    finally{clearTimeout(timer)}
  }
  async function ready() {
    if(performance.now()-last<1000)return cached
    checking??=database.rows('SELECT 1 AS ready FROM company_book JOIN ledger_totals USING(id,revision,entries) WHERE id=1')
      .then(rows=>rows.length===1&&rows[0].ready===1).catch(()=>false)
      .finally(()=>{checking=null})
    cached=await bounded(checking,false)
    last=performance.now()
    return cached
  }
  async function metrics(){
    const pool=database.poolState()
    const mem=process.memoryUsage()
    const lines:string[]=[]
    function describe(key:string,kind:string,help:string){
      lines.push('# HELP goldledger_'+key+' '+help,'# TYPE goldledger_'+key+' '+kind)
    }
    function gauge(key:string,value:number,help:string){
      describe(key,'gauge',help)
      lines.push('goldledger_'+key+' '+value)
    }
    gauge('ready',await ready()?1:0,'Whether the database and ledger summary are ready.')
    gauge('uptime_seconds',Math.floor(process.uptime()),'Process uptime in seconds.')
    gauge('memory_rss_bytes',mem.rss,'Resident memory in bytes.')
    gauge('memory_peak_rss_bytes',process.resourceUsage().maxRSS*1024,'Peak process resident memory in bytes.')
    gauge('memory_heap_bytes',mem.heapUsed,'JavaScript heap in use in bytes.')
    gauge('event_loop_delay_p99_seconds',Number((delay.percentile(99)/1e9).toFixed(6)),'Event loop p99 delay since the previous scrape.')
    delay.reset()
    gauge('http_active',active,'HTTP responses still in progress.')
    gauge('pool_open',pool.open,'Database connections open.')
    gauge('pool_idle',pool.idle,'Idle database connections.')
    gauge('pool_waiting',pool.waiting,'Database clients waiting for a connection.')
    describe('pool_errors_total','counter','Database pool and connection errors.')
    lines.push('goldledger_pool_errors_total '+pool.errors)
    const [resources]=await bounded(database.rows(
      "SELECT pg_total_relation_size('originals'::regclass)::text AS bytes,"+
      " count(*) FILTER(WHERE wait_event_type='Lock')::int AS locks,"+
      " count(*) FILTER(WHERE state='active' AND now()-query_start>interval '300 milliseconds')::int AS slow"+
      " FROM pg_stat_activity WHERE datname=current_database() AND usename=current_user")
      .catch(()=>[]),[] as Row[])
    if(resources){
      gauge('originals_storage_bytes',Number(resources.bytes),'Original attachments including indexes and TOAST in bytes.')
      gauge('database_lock_waiting',Number(resources.locks),'Service sessions waiting for database locks.')
      gauge('database_slow_active',Number(resources.slow),'Service queries active longer than 300 milliseconds.')
    }
    describe('http_requests_total','counter','HTTP requests by route and status class.')
    for(const [key,count] of codes)lines.push('goldledger_http_requests_total{'+key+'} '+count)
    describe('http_request_duration_seconds','histogram','HTTP response latency including failed requests.')
    const name='goldledger_http_request_duration_seconds'
    for(const [route,item] of counters){
      const label='route="'+route+'"'
      for(const [i,b] of thresholds.entries())lines.push(name+'_bucket{'+label+',le="'+b+'"} '+item.buckets[i])
      lines.push(name+'_bucket{'+label+',le="+Inf"} '+item.total,name+'_sum{'+label+'} '+item.time.toFixed(6),
        name+'_count{'+label+'} '+item.total)
    }
    describe('http_slow_total','counter','Requests taking longer than 300 milliseconds.')
    for(const [route,item] of counters)lines.push('goldledger_http_slow_total{route="'+route+'"} '+item.slow)
    return lines.join('\n')+'\n'
  }
  return {record,ready,metrics,stop(){delay.disable()}}
}
