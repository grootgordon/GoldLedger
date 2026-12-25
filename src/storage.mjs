import {validateBook,validateTrades,partSize as PART,filesOf as files} from './portable.mjs'
// One book, one writer. The row document includes its payments and the operation log.
// The numeric columns support inspections in SQLite without decoding those documents.
export const ddl = `
CREATE TABLE IF NOT EXISTS book_state (
 id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, directory_json TEXT NOT NULL, opening_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS journal (
 seq INTEGER PRIMARY KEY, reference TEXT NOT NULL UNIQUE, day TEXT NOT NULL,
 kind INTEGER NOT NULL CHECK(kind BETWEEN 0 AND 6), source_id INTEGER NOT NULL,
 target_id INTEGER NOT NULL, weight_mg INTEGER NOT NULL CHECK(weight_mg>0),
 cancelled INTEGER NOT NULL DEFAULT 0, document_json TEXT NOT NULL,
 CHECK(kind<>1 OR source_id<>target_id)
);
CREATE INDEX IF NOT EXISTS journal_day ON journal(day,seq);
CREATE TABLE IF NOT EXISTS evidence (
 asset TEXT NOT NULL, part INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(asset,part)
);
`
const key=()=>Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>b.toString(16).padStart(2,'0')).join('')
export class BookStore {
  constructor(connection){this.db=connection}
  async init(){
    const db=this.db
    await db.execute(ddl)
    const schema=(await db.query("SELECT sql FROM sqlite_master WHERE name='journal'")).values[0].sql
    if(!/kind BETWEEN 0 AND 4/i.test(schema))return
    // Rebuild only the constrained table. The index follows the old table until DROP.
    await db.beginTransaction()
    try{
      await db.execute(`ALTER TABLE journal RENAME TO journal_old;
        ${ddl}
        INSERT INTO journal SELECT * FROM journal_old;
        DROP TABLE journal_old;
        CREATE INDEX IF NOT EXISTS journal_day ON journal(day,seq);`,false)
      await db.commitTransaction()
    }catch(e){
      await db.rollbackTransaction()
      throw e
    }
  }
  async read(){
    const state=(await this.db.query('SELECT revision,directory_json,opening_json FROM book_state WHERE id=1')).values?.[0]
    const rows=[]
    for(;;){
      const page=(await this.db.query('SELECT document_json FROM journal WHERE seq>=? ORDER BY seq LIMIT 128',[rows.length])).values||[]
      for(const x of page){
        const r=JSON.parse(x.document_json)
        if(r.i!==rows.length)throw Error('sequence')
        rows.push(r)
      }
      if(page.length<128)break
    }
    if(!state){if(rows.length)throw Error('state');return null}
    const directory=JSON.parse(state.directory_json),opening=JSON.parse(state.opening_json)
    validateTrades(directory,rows,opening)
    return {revision:state.revision,opening,directory,rows}
  }
  async getImage(file){
    if(!/^[0-9a-f]{32}$/.test(file.asset)||!Number.isInteger(file.parts)||file.parts<1||file.parts>72)throw Error('asset')
    const buf=[]
    for(let i=0;i<file.parts;i+=4){
      const chunk=(await this.db.query('SELECT part,payload FROM evidence WHERE asset=? AND part>=? ORDER BY part LIMIT 4',[file.asset,i])).values||[]
      for(const x of chunk){
        if(x.part!==buf.length)throw Error('missing part')
        buf.push(x.payload)
      }
    }
    const bytes=buf.join('')
    if(buf.length!==file.parts||bytes.length!==file.chars||!/^data:image\/(png|jpeg|webp);base64,/.test(bytes))throw Error('invalid image')
    return bytes
  }
  async replace(book,revision){
    validateBook(book)
    await this.write(book.rows,book.opening,book.directory,revision,null,book.images)
  }
  async write(rows,opening,directory,revision,encode,replaceImages=null){
    validateTrades(directory,rows,opening)
    const db=this.db
    const saved=[]
    await db.beginTransaction()
    try{
      const current=(await db.query('SELECT revision FROM book_state WHERE id=1')).values?.[0]
      if((current?.revision??0)!==revision)throw Error('conflict')
      if(replaceImages){
        await db.run('DELETE FROM evidence',[],false)
        await db.run('DELETE FROM journal',[],false)
        for(const [asset,bytes] of Object.entries(replaceImages)){
          for(let n=0;n*PART<bytes.length;n++){
            await db.run('INSERT INTO evidence(asset,part,payload) VALUES (?,?,?)',[asset,n,bytes.slice(n*PART,(n+1)*PART)],false)
          }
        }
      }
      for(const r of rows){
        const doc=structuredClone(r)
        const original=files(r), objects=files(doc)
        for(const [j,file] of objects.entries()){
          delete file.url
          if(file.blob){
            const bytes=await encode(file.blob)
            if(!/^data:image\/(png|jpeg|webp);base64,/.test(bytes)||bytes.length>14000000)throw Error('image format')
            file.asset=key()
            file.chars=bytes.length
            file.parts=Math.ceil(bytes.length/PART)
            for(let n=0;n<file.parts;n++){
              await db.run('INSERT INTO evidence(asset,part,payload) VALUES (?,?,?)',[file.asset,n,bytes.slice(n*PART,(n+1)*PART)],false)
            }
            delete file.blob
            saved.push([original[j],file])
          }else if(!file.asset)throw Error('missing image')
        }
        const old=(await db.query('SELECT reference FROM journal WHERE seq=?',[r.i])).values?.[0]
        const docText=JSON.stringify(doc)
        if(old){
          if(old.reference!==r.id)throw Error('identity')
          await db.run('UPDATE journal SET cancelled=?,document_json=? WHERE seq=?',[r.voided?1:0,docText,r.i],false)
        }else{
          await db.run('INSERT INTO journal(seq,reference,day,kind,source_id,target_id,weight_mg,cancelled,document_json) VALUES(?,?,?,?,?,?,?,?,?)',
            [r.i,r.id,r.d,r.t,r.a,r.b,r.w,r.voided?1:0,docText],false)
        }
      }
      await db.run('INSERT OR REPLACE INTO book_state(id,revision,directory_json,opening_json) VALUES(1,?,?,?)',
        [revision+1,JSON.stringify(directory),JSON.stringify(opening)],false)
      await db.commitTransaction()
    }catch(e){
      try{await db.rollbackTransaction()}catch{}
      throw e
    }
    for(const [dest,src] of saved){
      if(dest.url)URL.revokeObjectURL(dest.url)
      delete dest.blob;delete dest.url
      Object.assign(dest,src)
    }
  }
}
