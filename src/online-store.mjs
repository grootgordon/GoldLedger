import {bookWriter} from './browser-store.mjs'
import {packBook,unpackBook} from './portable.mjs'

// Each session owns an isolated snapshot. Lost responses and conflicts leave the
// previous snapshot intact so a retry can never overwrite a newer revision.
export async function onlineStore(client){
  const {owner,revision}=await client.head()
  if(!Number.isSafeInteger(revision)||revision<0||!Number.isSafeInteger(owner))throw Error('服务返回的版本无效')
  let snapshot=null
  if(revision){
    snapshot=(await unpackBook(await client.readVersion(revision))).book
    if(snapshot.revision!==revision)throw Error('账本版本校验失败')
  }
  function reader(book){
    return {
      async read(){
        if(!book)return null
        const {images,...snap}=book
        return structuredClone(snap)
      },
      async getImage(file){
        const bytes=book?.images[file.asset]
        if(!bytes)throw Error('图片不存在')
        return bytes
      }
    }
  }
  async function update(base,build){
    if(base!==(snapshot?.revision??0))throw Error('conflict')
    const next=structuredClone(build(snapshot))
    next.revision=base+1
    const bytes=await packBook(reader(next),next.revision)
    const result=await client.publish(base,bytes)
    if(result.revision!==next.revision)throw Error('账本版本校验失败')
    snapshot=next
  }
  return {
    owner,client,
    read:()=>reader(snapshot).read(),
    getImage:file=>reader(snapshot).getImage(file),
    write:bookWriter(update),
    seed:book=>update(0,()=>book)
  }
}
