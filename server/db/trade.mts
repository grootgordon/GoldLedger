import type {Dict} from './access.mts'

export type Profile={type:string,stock:boolean}
export type Directory={
  names:(string|null)[],profiles:(Profile|null)[],archived:number[],labels:(string|null)[],
  links:number[][],cardOrder?:number[],log:string[],legacyBuyers:number[]
}
export type State={revision:number,entries:number,directory:Directory,opening:number[],balances:number[]}
type Proof={asset:string,who:string,time:string,type:string,src:string,note:string,chars:number,parts:number}
type Payment={by:string,time:string,amount:number,files:Proof[],from:string,to:string,method?:string}
export type Entry={
  id:string,i:number,t:number,a:number,b:number,d:string,w:number,note:string,price:number|null,total:number|null,
  pays:Payment[],files:Proof[],logs:[string,string,string][],material?:string,buyer?:number,direct?:true,voided?:string
}

const codes=['CG','ZC','CR','QC','XF','XS','ZY']
const methods=['现金','微信','支付宝','其他']

export function check(value:unknown):asserts value {
  if(!value)throw Object.assign(Error('invalid command'),{status:422})
}

export function text(value:unknown,max:number,empty=false):value is string {
  return typeof value==='string'&&value.length<=max&&(empty||!!value.trim())&&!value.includes('\0')
}
export function weight(value:unknown):value is number {
  return typeof value==='number'&&Number.isSafeInteger(value)&&Math.abs(value)<=99999999000
}
function amount(value:unknown):value is number {
  return typeof value==='number'&&Number.isSafeInteger(value)&&value>0&&value<=99999999900
}
function day(value:unknown):value is string {
  return typeof value==='string'&&/^\d{4}-\d\d-\d\d$/.test(value)&&value>='2000-01-01'&&
    Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value
}

// Price is in yuan per gram with up to four decimals. Round just once,
// after multiplication, including exact half-cent results.
export function tradeTotal(milligrams:number,price:number){
  const units=BigInt(Math.round(price*10000))
  return Number((BigInt(milligrams)*units+50000n)/100000n)
}

export function createEntry(state:State,input:Dict,time:string):Entry {
  const {t,a,b,w,d,note='',price=null,material,direct,buyer}=input
  const {profiles,archived}=state.directory
  const active=(i:unknown):i is number=>typeof i==='number'&&Number.isInteger(i)&&!!profiles[i]&&!archived.includes(i)
  const party=(i:unknown):i is number=>active(i)&&profiles[i]?.type!=='本店'
  check(typeof t==='number'&&Number.isInteger(t)&&t>=0&&t<codes.length&&day(d)&&d<=time.slice(0,10))
  check(active(b)&&profiles[b]?.stock&&weight(w)&&w>0&&text(note,120,t!==6))
  check(typeof a==='number'&&(t===0?party(a):t===1?active(a)&&profiles[a]?.stock&&a!==b:a===b))
  check(direct===undefined||direct===true&&t===0&&a!==b)
  check(input.manual===undefined||typeof input.manual==='boolean')
  check(price===null||typeof price==='number'&&price>0&&price<=999999&&Number(price.toFixed(4))===price)
  const i=state.entries
  const id=codes[t]+d.slice(2).replaceAll('-','')+'-'+String(i+1).padStart(3,'0')
  const row:Entry={id,i,t,a,b,d,w,note,price,total:null,pays:[],files:[],logs:[]}
  if(t===0||t===5){
    if(material!==undefined){
      check(typeof material==='string'&&['板料','旧料','散料'].includes(material))
      row.material=material
    }
    if(t===5){
      check(party(buyer))
      row.buyer=buyer
    }
    if(direct)row.direct=true
    const total=price!==null&&!input.manual?tradeTotal(w,price):input.total??null
    check(amount(total)||t===0&&total===null)
    row.total=total
  }else check(price===null&&input.total==null&&material===undefined)
  check(t===5||buyer===undefined)
  state.entries++
  return row
}

export function addPayment(row:Entry,p:Dict,dir:Directory,time:string){
  check((row.t===0||row.t===5)&&amount(p.amount)&&text(p.by,20))
  check(typeof p.time==='string'&&/^\d{4}-\d\d-\d\d ([01]\d|2[0-3]):[0-5]\d$/.test(p.time)&&day(p.time.slice(0,10)))
  check(p.time.slice(0,10)<=time.slice(0,10))
  const pay={by:p.by,time:p.time,amount:p.amount,files:[]}
  const paid=row.pays.reduce((n,x)=>n+x.amount,p.amount)
  check(Number.isSafeInteger(paid))
  if(row.t===5){
    check(row.total!==null&&paid<=row.total&&p.time>=row.d)
    check(typeof p.to==='string'&&[...methods,'银行转账'].includes(p.to))
    const from=row.buyer===undefined?undefined:dir.names[row.buyer]
    check(from)
    row.pays.push({...pay,to:p.to,from})
  }else if(p.method!==undefined){
    check(typeof p.method==='string'&&methods.includes(p.method))
    const to=dir.names[row.a]
    check(to)
    row.pays.push({...pay,from:p.method,method:p.method,to})
  }else{
    check(text(p.from,70)&&text(p.to,70)&&p.from.trim().length>=5&&p.to.trim().length>=5)
    row.pays.push({...pay,from:p.from,to:p.to})
  }
}

export function applyWeight(balances:number[],row:Entry,sign:1|-1){
  if(row.t===1)balances[row.a]-=sign*row.w
  balances[row.b]+=sign*(row.t>=3?-row.w:row.w)
}
