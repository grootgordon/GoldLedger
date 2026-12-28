const {test}=require('node:test')
const assert=require('node:assert/strict')
const {createHash}=require('node:crypto')
const {readFileSync,readdirSync}=require('node:fs')
const {join}=require('node:path')

const normalize=s=>s.replaceAll('\r\n','\n')
const digest=body=>createHash('sha256').update(normalize(body)).digest('hex')
const filename=/^\d{4}-[a-z0-9-]+\.md$/
const sealed=status=>status==='已冻结'||status==='已替代'

// The current status lives in the index. A superseded ADR retains its original text.
function verify(index,documents,manifest){
  const rows=new Map()
  for(const line of normalize(index).split('\n').filter(s=>/^\|\s*\[\d/.test(s))){
    const cells=line.split('|').map(c=>c.trim())
    const ref=/^\[(\d{4})\]\(([^)]+)\)$/.exec(cells[1])
    assert.ok(ref&&filename.test(ref[2])&&ref[2].startsWith(ref[1]+'-'),'索引编号与文件名不符')
    const [,id,name]=ref,status=cells[3]
    assert.equal(id,String(rows.size+1).padStart(4,'0'),'ADR 编号重复、缺失或顺序错误')
    assert.ok(['提案','验证中','已冻结','已否决','已替代'].includes(status),'ADR 状态错误')
    const text=documents.get(name)
    assert.ok(text,'索引中缺少对应的正文')
    const body=normalize(text)
    assert.ok(body.startsWith('# ADR-'+id+' '),'正文编号不符')
    const declared=body.match(/^\|\s*状态\s*\|\s*([^| ]+)\s*\|/m)?.[1]||
      body.match(/^(已冻结|提案|验证中|已否决)/m)?.[1]
    assert.equal(declared,sealed(status)?'已冻结':status,'索引与正文状态不符')
    rows.set(id,{name,status,replacement:cells[5],body})
  }
  assert.ok(rows.size>0&&rows.size===documents.size,'存在未登记或重复的 ADR')
  const expected=[]
  for(const [id,{name,status,replacement,body}] of rows){
    if(status==='已替代'){
      const next=replacement?.match(/\[(\d{4})\]\(([^)]+)\)/)
      const target=next&&rows.get(next[1])
      assert.ok(target&&next[1]>id&&target.name===next[2]&&sealed(target.status),'替代记录必须指向后续已冻结的决定')
    }
    if(sealed(status))expected.push(digest(body)+'  '+name+'\n')
  }
  assert.ok(expected.join('')===normalize(manifest),'冻结清单与正文不符，核对新增项或恢复误改的历史正文')
}

test('ADR 索引完整，已冻结与已替代的历史正文保持原样',()=>{
  const folder=join(__dirname,'..','docs','adr')
  const read=name=>readFileSync(join(folder,name),'utf8')
  const documents=new Map()
  for(const file of readdirSync(folder,{withFileTypes:true})){
    if(!/^\d.*\.md$/i.test(file.name))continue
    assert.ok(file.isFile()&&filename.test(file.name),'ADR 文件名或类型不符')
    documents.set(file.name,read(file.name))
  }
  verify(read('README.md'),documents,read('frozen.sha256'))
})

test('ADR 可新提议、冻结和替代，不能把未通过的提案当作替代依据',()=>{
  const first='# ADR-0001 选择\n\n已冻结。\n'
  const proposal='# ADR-0002 新选择\n\n| 状态 | 提案 |\n'
  const final=proposal.replace('提案','已冻结')
  const old='| [0001](0001-old.md) | 选择 | 已冻结 | 全部 | 无 |\n'
  const next='| [0002](0002-new.md) | 新选择 | 提案 | 全部 | 替代 0001 |\n'
  const replaced=old.replace('已冻结','已替代').replace('无','由 [0002](0002-new.md) 替代')
  const docs=new Map([['0001-old.md',first],['0002-new.md',proposal]])
  const pins=digest(first)+'  0001-old.md\n'
  verify(old+next,docs,pins)
  assert.throws(()=>verify(replaced+next,docs,pins),/替代记录/)
  assert.throws(()=>verify(old,docs,pins),/未登记/)
  assert.throws(()=>verify(old+old,docs,pins),/重复/)
  const index=replaced+next.replace('提案','已冻结')
  assert.throws(()=>verify(index,docs,pins),/状态/)
  docs.set('0002-new.md',final)
  assert.throws(()=>verify(index,docs,pins),/冻结清单/)
  const both=pins+digest(final)+'  0002-new.md\n'
  docs.set('0001-old.md',first.replaceAll('\n','\r\n'))
  verify(index,docs,both.replaceAll('\n','\r\n'))
  docs.set('0001-old.md',first+'改写原决定。\n')
  assert.throws(()=>verify(index,docs,both),/冻结清单/)
})
