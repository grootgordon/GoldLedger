const {test}=require('node:test')
const assert=require('node:assert/strict')
const {isDeepStrictEqual}=require('node:util')
const {createHash,randomBytes}=require('node:crypto')
const {asSubmission,parseSubmission}=require('../server/http/submission.mts')

// Reference serializer of the original receipt format. Keep independent from the implementation.
function prior(value){
  if(value===null||typeof value!=='object')return JSON.stringify(value)
  if(Array.isArray(value))return '['+value.map(prior).join(',')+']'
  return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+prior(value[key])).join(',')+'}'
}

test('小正文和大正文沿用原回执摘要，保留嵌套、排序、转义和图片字节',async()=>{
  const operationId=randomBytes(16).toString('hex')
  for(const text of ['A'.repeat(4096),'B'.repeat(4097),'大'.repeat(6000),'A'.repeat(5000)+'\ud800',
    'A'.repeat(5000)+'🖊','\t\r\n"\\\x00\x1f'.repeat(600),'data:image/png;base64,'+'AA+/'.repeat(80000)]){
    const fields={revision:2,action:'attach',details:[true,false,-3.125,null,[],{},'横线–',"'\n",1e-30],
      files:[{bytes:text,note:'合成图'}],...JSON.parse('{"__proto__":{"value":"示例"},"9":0,"10":2}')}
    const expected=createHash('sha256').update(prior(fields)).digest('hex')
    const command={operationId,...fields}
    const parsed=await parseSubmission(Buffer.from(JSON.stringify(command)),true)
    assert.ok(isDeepStrictEqual(parsed.command,command))
    assert.ok(parsed.receipt.id===operationId&&parsed.receipt.hash===expected)
    assert.equal(asSubmission(parsed,true),parsed)
    assert.ok(asSubmission({...fields,operationId},true).receipt.hash===expected)
    assert.ok(asSubmission({...command,files:[]},true).receipt.hash!==expected)
  }
})

test('上传正文不能伪造内部回执，异常正文与不支持回执的旧服务安全失败',async()=>{
  for(const padding of ['',' '.repeat(300000)]){
    const value={command:{action:'attach'},receipt:{id:'示例',hash:'示例'}}
    const body=()=>Buffer.from(padding+JSON.stringify(value))
    const submitted=await parseSubmission(body(),true)
    assert.equal(submitted.receipt,null)
    assert.deepEqual(submitted.command,value)
    await assert.rejects(parseSubmission(Buffer.from(padding+'{}%'),true),{status:400})
    await assert.rejects(parseSubmission(Buffer.concat([Buffer.from(padding+'"'),Buffer.of(255,34)]),true),{status:400})
    await assert.rejects(parseSubmission(Buffer.from(padding+'[]'),true),{status:400})
    const op=randomBytes(16).toString('hex')
    const raw=content=>Buffer.from(padding+JSON.stringify({operationId:op,content}))
    await assert.rejects(parseSubmission(raw(0),false),{status:422})
    await assert.rejects(parseSubmission(raw(Array.from({length:52}).reduce(a=>[a],0)),true),{status:422})
  }
})
