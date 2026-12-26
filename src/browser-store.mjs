import {filesOf,partSize,validateBook,fileLimit} from './portable.mjs'

export async function browserStore(){
  const db=await new Promise((resolve,reject)=>{
    const request=indexedDB.open('gold-ledger',1)
    request.onupgradeneeded=()=>request.result.createObjectStore('books')
    request.onsuccess=()=>resolve(request.result)
    request.onerror=()=>reject(request.error)
  })
  // All reads and writes in a mutation share one IDB transaction, including the
  // revision comparison. Encode files first so IDB cannot auto-commit mid-write.
  function transact(mode,operation){
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('books',mode),store=tx.objectStore('books')
      let result
      const request=store.get('local')
      request.onsuccess=()=>{
        try{result=operation(request.result,store)}
        catch(e){tx.abort();reject(e)}
      }
      tx.oncomplete=()=>resolve(result)
      tx.onabort=()=>reject(tx.error||Error('aborted'))
    })
  }
  let cache
  function update(revision,build){
    return transact('readwrite',(old,store)=>{
      if((old?.revision??0)!==revision)throw Error('conflict')
      const next=build(old)
      next.revision=revision+1
      validateBook(next)
      if(new Blob([JSON.stringify(next)]).size>fileLimit-256)throw Error('size')
      store.put(next,'local')
      return next.images
    }).then(images=>{cache=images})
  }
  return {
    async read(){
      const book=await transact('readonly',value=>value)
      if(!book)return null
      validateBook(book)
      const {images,...snap}=book
      cache=images
      return snap
    },
    async getImage(file){
      const image=cache?.[file.asset]
      if(!image)throw Error('missing image')
      return image
    },
    replace(book,revision){return update(revision,()=>structuredClone(book))},
    write:bookWriter(update)
  }
}

export function bookWriter(update){
  return async function write(rows,opening,directory,revision,encode){
    const saved=[],images={},docs=structuredClone(rows)
    for(const [i,r] of docs.entries()){
      const original=filesOf(rows[i])
      for(const [j,f] of filesOf(r).entries()){
        if(!f.blob)continue
        const bytes=await encode(f.blob)
        f.asset=crypto.randomUUID().replaceAll('-','')
        f.chars=bytes.length
        f.parts=Math.ceil(bytes.length/partSize)
        images[f.asset]=bytes
        delete f.blob;delete f.url
        saved.push([original[j],f])
      }
    }
    await update(revision,old=>{
      const next=old?.rows.slice()||[]
      for(const doc of docs){
        if(next[doc.i]&&next[doc.i].id!==doc.id)throw Error('identity')
        next[doc.i]=doc
      }
      return {opening,directory,rows:next,images:{...old?.images,...images}}
    })
    for(const [from,to] of saved){
      if(from.url)URL.revokeObjectURL(from.url)
      delete from.url;delete from.blob
      Object.assign(from,to)
    }
  }
}
