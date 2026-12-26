package com.example.goldledger;

import android.app.Activity;
import android.content.Intent;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.net.Uri;
import android.system.Os;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.*;
import java.security.MessageDigest;
import java.text.SimpleDateFormat;
import java.util.*;
import java.util.zip.*;

/** File I/O stays native. Images are already in the SQLite evidence table. */
@CapacitorPlugin(name="GoldBackup")
public class GoldBackupPlugin extends Plugin {
    private static final String FORMAT="goldledger-sqlite-1";
    private static final String DB="goldledgerSQLite.db";
    private static final int BUFFER=128*1024;
    private static final long MANIFEST_LIMIT=64*1024;
    private File live(){return getContext().getDatabasePath(DB);}
    private File stage(){return new File(live().getParentFile(),"goldledger.restore-stage.db");}
    private File rollback(){return new File(live().getParentFile(),"goldledger.pre-restore.db");}
    private File archive(){return new File(getContext().getCacheDir(),"goldledger-transfer.goldbackup");}
    private File selected(){return new File(getContext().getCacheDir(),"goldledger-selected.goldbackup");}
    private static void check(boolean ok,String why)throws IOException{if(!ok)throw new IOException(why);}
    private static void clear(File f)throws IOException{if(f.exists()&&!f.delete())throw new IOException("Cannot remove staging file");}
    private static void clearSidecars(File f)throws IOException{
        for(String suffix:new String[]{"-wal","-shm","-journal"})clear(new File(f.getPath()+suffix));
    }
    private static void clearStage(File f)throws IOException{clearSidecars(f);clear(f);}
    private static void noJournal(File f)throws IOException{
        for(String suffix:new String[]{"-wal","-journal"}){
            File side=new File(f.getPath()+suffix);
            check(!side.exists()||side.length()==0,"Database still has uncheckpointed journal");
        }
    }
    private static void copy(InputStream in,OutputStream out,long max)throws IOException{
        byte[] buf=new byte[BUFFER];long total=0;int n;
        while((n=in.read(buf))!=-1){total+=n;check(total<=max,"File exceeds allowed space");out.write(buf,0,n);}
    }
    private static void copyFile(File src,File dst)throws IOException{
        try(InputStream in=new BufferedInputStream(new FileInputStream(src));FileOutputStream out=new FileOutputStream(dst)){
            copy(in,out,Long.MAX_VALUE);out.getFD().sync();
        }
    }
    private static String hash(InputStream in)throws Exception{
        MessageDigest md=MessageDigest.getInstance("SHA-256");byte[] b=new byte[BUFFER];int n;
        while((n=in.read(b))!=-1)md.update(b,0,n);
        StringBuilder hex=new StringBuilder(64);for(byte x:md.digest())hex.append(String.format(Locale.ROOT,"%02x",x&255));return hex.toString();
    }
    private static String hash(File f)throws Exception{try(InputStream in=new FileInputStream(f)){return hash(in);}}
    private static String time(String pattern){SimpleDateFormat f=new SimpleDateFormat(pattern,Locale.ROOT);f.setTimeZone(TimeZone.getTimeZone("Asia/Shanghai"));return f.format(new Date());}
    private static long scalar(SQLiteDatabase db,String sql)throws IOException{
        try(Cursor c=db.rawQuery(sql,null)){check(c.moveToFirst(),"Missing database query");return c.getLong(0);}
    }
    private static void columns(SQLiteDatabase db,String table,String... expected)throws IOException{
        try(Cursor c=db.rawQuery("PRAGMA table_info("+table+")",null)){
            int i=0;while(c.moveToNext()){check(i<expected.length&&expected[i++].equals(c.getString(1)),"Unexpected schema: "+table);}
            check(i==expected.length,"Missing schema: "+table);
        }
    }
    private static final class Counts {boolean emptyState;long accounts,customers,parties,rows,payments,images,voided,netMg,parts;Set<String> assets=new HashSet<>();
        JSONObject json()throws Exception{return new JSONObject().put("accounts",accounts).put("customers",customers).put("parties",parties).put("rows",rows).put("payments",payments).put("images",images).put("voided",voided).put("netMg",netMg);}
    }
    private static void imageList(SQLiteDatabase db,JSONArray files,Counts counts)throws Exception{
        for(int i=0;i<files.length();i++){
            JSONObject f=files.getJSONObject(i);String asset=f.getString("asset");
            int parts=f.getInt("parts"),chars=f.getInt("chars");
            check(asset.matches("[0-9a-f]{32}")&&parts>0&&parts<=72&&chars>0&&chars<=14000000&&counts.assets.add(asset),"Invalid image reference");
            int count=0,length=0;
            try(Cursor c=db.rawQuery("SELECT part,payload FROM evidence WHERE asset=? ORDER BY part",new String[]{asset})){
                while(c.moveToNext()){
                    check(c.getInt(0)==count,"Missing image chunk");
                    String payload=c.getString(1);
                    check(payload.length()>0&&payload.length()<=192*1024,"Invalid image chunk");
                    if(count==0)check(payload.startsWith("data:image/png;base64,")||payload.startsWith("data:image/jpeg;base64,")||payload.startsWith("data:image/webp;base64,"),"Invalid image format");
                    length+=payload.length();count++;
                }
            }
            check(count==parts&&length==chars,"Incomplete image");
            counts.images++;counts.parts+=count;
        }
    }
    private static Counts inspect(File file)throws Exception{
        check(file.isFile()&&file.length()>0,"Missing SQLite snapshot");
        SQLiteDatabase db=SQLiteDatabase.openDatabase(file.getPath(),null,SQLiteDatabase.OPEN_READONLY|SQLiteDatabase.NO_LOCALIZED_COLLATORS);
        try{
            try(Cursor c=db.rawQuery("PRAGMA integrity_check",null)){check(c.moveToFirst()&&"ok".equals(c.getString(0))&&!c.moveToNext(),"SQLite integrity check failed");}
            try(Cursor c=db.rawQuery("PRAGMA foreign_key_check",null)){check(!c.moveToFirst(),"Foreign key check failed");}
            try(Cursor c=db.rawQuery("SELECT type,name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'",null)){
                while(c.moveToNext()){
                    String type=c.getString(0),name=c.getString(1);
                    check(("table".equals(type)&&Arrays.asList("book_state","journal","evidence","android_metadata").contains(name))||("index".equals(type)&&"journal_day".equals(name)),"Unexpected database object");
                }
            }
            columns(db,"book_state","id","revision","directory_json","opening_json");
            columns(db,"journal","seq","reference","day","kind","source_id","target_id","weight_mg","cancelled","document_json");
            columns(db,"evidence","asset","part","payload");
            Counts n=new Counts();
            Set<Integer> suppliers=new HashSet<>(),stock=new HashSet<>(),parties=new HashSet<>();
            JSONArray legacy=null;
            try(Cursor c=db.rawQuery("SELECT revision,directory_json,opening_json FROM book_state WHERE id=1",null)){
                if(c.moveToFirst()){
                    check(c.getLong(0)>=1,"Invalid revision");
                    JSONObject dir=new JSONObject(c.getString(1));JSONArray names=dir.getJSONArray("names"),opening=new JSONArray(c.getString(2));
                    JSONArray links=dir.getJSONArray("links");
                    check(names.length()==opening.length()&&links.length()==names.length(),"Invalid directory");
                    HashSet<String> seen=new HashSet<>();
                    for(int i=0;i<names.length();i++){
                        long initial=opening.getLong(i);
                        // IDs never move. Only unreferenced, empty accounts may be deleted.
                        if(names.isNull(i)){
                            check(initial==0&&links.getJSONArray(i).length()==0,"Deleted supplier has data");
                            continue;
                        }
                        check(names.get(i) instanceof String,"Invalid supplier name");
                        String name=names.getString(i);
                        check(!name.trim().isEmpty()&&name.length()<=48&&seen.add(name),"Invalid supplier");
                        suppliers.add(i);
                        n.netMg=Math.addExact(n.netMg,initial);
                    }
                    if(dir.has("archived")){
                        JSONArray archived=dir.getJSONArray("archived");
                        Set<Integer> ids=new HashSet<>();
                        for(int i=0;i<archived.length();i++){
                            int id=archived.getInt(i);
                            check(archived.get(i) instanceof Integer&&suppliers.contains(id)&&ids.add(id),"Invalid archived supplier");
                        }
                    }
                    if(dir.has("customers")){
                        JSONArray customers=dir.getJSONArray("customers");
                        n.customers=customers.length();
                        for(int i=0;i<customers.length();i++){
                            JSONObject item=customers.getJSONObject(i);
                            check(item.get("name") instanceof String&&!item.getString("name").trim().isEmpty()&&item.getString("name").length()<=48&&item.get("archived") instanceof Boolean,"Invalid customer");
                        }
                    }
                    if(dir.has("profiles")){
                        JSONArray profiles=dir.getJSONArray("profiles");
                        check(n.customers==0&&profiles.length()==names.length(),"Invalid profiles");
                        for(int i=0;i<profiles.length();i++){
                            if(names.isNull(i)){check(profiles.isNull(i),"Deleted profile");continue;}
                            JSONObject profile=profiles.getJSONObject(i);
                            String type=profile.getString("type");
                            check(Arrays.asList("公司","个人","未分类","本店").contains(type)&&profile.get("stock") instanceof Boolean,"Invalid profile");
                            if(!"本店".equals(type))parties.add(i);
                            if(profile.getBoolean("stock"))stock.add(i);
                            else check(opening.getLong(i)==0&&parties.contains(i),"Invalid opening");
                        }
                        legacy=dir.getJSONArray("legacyBuyers");
                        Set<Integer> mapped=new HashSet<>();
                        for(int i=0;i<legacy.length();i++){
                            int id=legacy.getInt(i);
                            check(legacy.get(i) instanceof Integer&&parties.contains(id)&&mapped.add(id),"Invalid old buyer");
                        }
                    }else{
                        stock.addAll(suppliers);
                        parties.addAll(suppliers);
                    }
                    if(dir.has("cardOrder")){
                        JSONArray order=dir.getJSONArray("cardOrder");
                        Set<Integer> remaining=new HashSet<>(stock);
                        for(int i=0;i<order.length();i++){
                            check(order.get(i) instanceof Integer&&remaining.remove(order.getInt(i)),"Invalid card order");
                        }
                        check(remaining.isEmpty()&&legacy!=null,"Missing stock card");
                    }
                    n.accounts=stock.size();
                    n.parties=parties.size()+n.customers;
                }else{
                    n.emptyState=true;
                    check(scalar(db,"SELECT COUNT(*) FROM journal")==0,"Missing book state");
                }
            }
            try(Cursor c=db.rawQuery("SELECT seq,reference,day,kind,source_id,target_id,weight_mg,cancelled,document_json FROM journal ORDER BY seq",null)){
                while(c.moveToNext()){
                    JSONObject r=new JSONObject(c.getString(8));long seq=c.getLong(0);int t=c.getInt(3),a=c.getInt(4),b=c.getInt(5);long w=c.getLong(6);boolean voided=!r.optString("voided","").isEmpty();
                    check(seq==n.rows&&r.getLong("i")==seq&&r.getString("id").equals(c.getString(1))&&r.getString("d").equals(c.getString(2))&&r.getInt("t")==t&&r.getInt("a")==a&&r.getInt("b")==b&&r.getLong("w")==w&&c.getInt(7)==(voided?1:0),"Journal mismatch");
                    check(t>=0&&t<=6&&(t==0?parties:stock).contains(a)&&stock.contains(b)&&w>0&&(t!=1||a!=b),"Invalid journal");
                    imageList(db,r.getJSONArray("files"),n);
                    JSONArray pays=r.getJSONArray("pays");check(t==0||t==5||pays.length()==0,"Invalid payment links");
                    if(t==5){
                        check(a==b&&r.getLong("total")>0,"Invalid sale");
                        if(r.has("buyer"))check(legacy!=null&&!r.has("customer")&&r.get("buyer") instanceof Integer&&parties.contains(r.getInt("buyer")),"Invalid buyer");
                        else check(r.get("customer") instanceof Integer&&r.getInt("customer")>=0&&r.getInt("customer")<(legacy==null?n.customers:legacy.length()),"Invalid old buyer");
                    }
                    if(t==6)check(a==b&&!r.getString("note").trim().isEmpty()&&r.isNull("total")&&r.isNull("price"),"Invalid consumption");
                    long paid=0;
                    for(int i=0;i<pays.length();i++){
                        JSONObject p=pays.getJSONObject(i);
                        check(p.getLong("amount")>0,"Invalid payment");
                        paid=Math.addExact(paid,p.getLong("amount"));
                        if(t==5)check(paid<=r.getLong("total"),"Invalid receipt");
                        imageList(db,p.getJSONArray("files"),n);
                        n.payments++;
                    }
                    n.rows++;if(voided)n.voided++;else if(t!=1)n.netMg=Math.addExact(n.netMg,t>=3?-w:w);
                }
            }
            check(n.parts==scalar(db,"SELECT COUNT(*) FROM evidence"),"Orphaned evidence");
            return n;
        }finally{db.close();}
    }
    private static JSONObject manifest(File f,Counts n)throws Exception{
        return n.json().put("format",FORMAT).put("created",time("yyyy-MM-dd HH:mm:ss")).put("sha256",hash(f)).put("size",f.length());
    }
    private static void makeArchive(File source,File target,JSONObject manifest)throws Exception{
        try(FileOutputStream fos=new FileOutputStream(target);ZipOutputStream zip=new ZipOutputStream(new BufferedOutputStream(fos))){
            zip.putNextEntry(new ZipEntry("manifest.json"));zip.write(manifest.toString().getBytes("UTF-8"));zip.closeEntry();
            zip.putNextEntry(new ZipEntry("ledger.sqlite"));try(InputStream in=new FileInputStream(source)){copy(in,zip,Long.MAX_VALUE);}zip.closeEntry();zip.finish();zip.flush();fos.getFD().sync();
        }
    }
    private static JSONObject extractArchive(File input,File output)throws Exception{
        try(ZipFile zip=new ZipFile(input)){
            check(zip.size()==2&&zip.getEntry("manifest.json")!=null&&zip.getEntry("ledger.sqlite")!=null,"Invalid archive layout");
            JSONObject m;
            try(InputStream in=zip.getInputStream(zip.getEntry("manifest.json"));ByteArrayOutputStream out=new ByteArrayOutputStream()){copy(in,out,MANIFEST_LIMIT);m=new JSONObject(out.toString("UTF-8"));}
            check(FORMAT.equals(m.getString("format"))&&m.getLong("size")>0&&m.getString("sha256").matches("[0-9a-f]{64}"),"Unknown backup format");
            check(m.getLong("size")<output.getParentFile().getUsableSpace(),"Insufficient room for restore");
            try(InputStream in=zip.getInputStream(zip.getEntry("ledger.sqlite"));FileOutputStream out=new FileOutputStream(output)){
                copy(in,out,m.getLong("size"));out.getFD().sync();
            }
            check(output.length()==m.getLong("size")&&hash(output).equals(m.getString("sha256")),"Backup checksum failed");
            Counts counts=inspect(output);
            JSONObject n=counts.json();
            // Versions through 0.2.2 counted four placeholders even without a book_state row.
            if(counts.emptyState&&m.getLong("accounts")==4)m.put("accounts",0);
            for(String key:new String[]{"accounts","rows","payments","images","voided","netMg"})check(m.getLong(key)==n.getLong(key),"Backup count mismatch");
            check(m.optLong("customers",0)==counts.customers,"Customer count mismatch");
            check(!m.has("parties")||m.getLong("parties")==counts.parties,"Party count mismatch");
            m.put("parties",counts.parties);
            return m;
        }
    }
    private static JSObject result(JSONObject json)throws Exception{return new JSObject(json.toString());}
    @PluginMethod public void save(PluginCall call){
        if(BuildConfig.ONLINE){call.reject("联网版不支持本机账本");return;}
        try{
            File src=live(),out=archive();noJournal(src);
            JSONObject m=manifest(src,inspect(src));clear(out);makeArchive(src,out,m);
            Intent intent=new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("application/octet-stream");
            intent.putExtra(Intent.EXTRA_TITLE,"GoldLedger-"+time("yyyyMMdd-HHmmss")+".goldbackup");
            getBridge().executeOnMainThread(()->{try{startActivityForResult(call,intent,"saved");}catch(Exception e){archive().delete();call.reject("无法打开文件管理："+e.getMessage());}});
        }catch(Exception e){archive().delete();call.reject("备份失败："+e.getMessage());}
    }
    @PluginMethod public void saveReport(PluginCall call){
        Intent intent=new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
            .setType(call.getString("type","application/octet-stream"))
            .putExtra(Intent.EXTRA_TITLE,call.getString("name"));
        getBridge().executeOnMainThread(()->{
            try{startActivityForResult(call,intent,"reportSaved");}
            catch(Exception e){call.reject("无法打开文件管理",e);}
        });
    }
    @ActivityCallback private void reportSaved(PluginCall call,ActivityResult r){
        File report=new File(getContext().getCacheDir(),"goldledger-report.tmp");
        if(call==null){report.delete();return;}
        getBridge().execute(()->finishSave(call,r,report));
    }
    @ActivityCallback private void saved(PluginCall call,ActivityResult r){
        if(call!=null)getBridge().execute(()->finishSave(call,r,archive()));
    }
    private void finishSave(PluginCall call,ActivityResult r,File source){
        if(r.getResultCode()!=Activity.RESULT_OK||r.getData()==null){source.delete();call.resolve(new JSObject().put("cancelled",true));return;}
        try{
            Uri u=r.getData().getData();check(u!=null,"Missing destination");
            String expected=hash(source);
            try(InputStream in=new FileInputStream(source);OutputStream out=getContext().getContentResolver().openOutputStream(u,"wt")){check(out!=null,"Cannot open destination");copy(in,out,Long.MAX_VALUE);out.flush();}
            try(InputStream in=getContext().getContentResolver().openInputStream(u)){check(in!=null&&expected.equals(hash(in)),"Saved file checksum failed");}
            call.resolve(new JSObject().put("verified",true));
        }catch(Exception e){call.reject("保存或读回校验失败："+e.getMessage());}finally{source.delete();}
    }
    @PluginMethod public void pick(PluginCall call){
        if(BuildConfig.ONLINE){call.reject("联网版不支持本机账本");return;}
        Intent i=new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
        getBridge().executeOnMainThread(()->{try{startActivityForResult(call,i,"picked");}catch(Exception e){call.reject("无法选择备份："+e.getMessage());}});
    }
    @ActivityCallback private void picked(PluginCall call,ActivityResult r){
        if(call!=null)getBridge().execute(()->finishPick(call,r));
    }
    private void finishPick(PluginCall call,ActivityResult r){
        if(r.getResultCode()!=Activity.RESULT_OK||r.getData()==null){call.resolve(new JSObject().put("cancelled",true));return;}
        try{
            clearStage(stage());clear(selected());
            Uri u=r.getData().getData();check(u!=null,"Missing backup");
            try(InputStream in=getContext().getContentResolver().openInputStream(u);FileOutputStream out=new FileOutputStream(selected())){
                check(in!=null,"Cannot read backup");copy(in,out,selected().getParentFile().getUsableSpace());out.getFD().sync();
            }
            JSONObject m=extractArchive(selected(),stage());
            call.resolve(result(m));
        }catch(Exception e){try{clearStage(stage());}catch(Exception ignored){}call.reject("备份无效，原账本未改动："+e.getMessage());}finally{selected().delete();}
    }
    @PluginMethod public void discard(PluginCall call){try{clearStage(stage());call.resolve();}catch(Exception e){call.reject("无法清理暂存："+e.getMessage());}}
    @PluginMethod public void activate(PluginCall call){
        if(BuildConfig.ONLINE){call.reject("联网版不支持本机账本");return;}
        try{
            File current=live(),staged=stage(),old=rollback(),temp=new File(old.getPath()+".tmp");
            noJournal(current);noJournal(staged);inspect(staged);
            clear(temp);copyFile(current,temp);noJournal(old);clearSidecars(old);Os.rename(temp.getPath(),old.getPath());
            check(hash(current).equals(hash(old)),"Current ledger rollback verification failed");
            clearSidecars(current);
            Os.rename(staged.getPath(),current.getPath());
            call.resolve();
        }catch(Exception e){call.reject("未替换账本："+e.getMessage());}
    }
    @PluginMethod public void rollback(PluginCall call){
        if(BuildConfig.ONLINE){call.reject("联网版不支持本机账本");return;}
        try{
            File old=rollback(),current=live(),temp=stage();
            check(old.isFile(),"No previous ledger");noJournal(current);inspect(old);clearStage(temp);copyFile(old,temp);
            clearSidecars(current);
            Os.rename(temp.getPath(),current.getPath());call.resolve();
        }catch(Exception e){call.reject("无法自动回退，请勿卸载："+e.getMessage());}
    }
}
