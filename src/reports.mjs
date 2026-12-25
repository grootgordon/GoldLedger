import {strToU8,zipSync} from 'fflate'

// Project only report fields. No account numbers, log entries or
// internal notes and storage locations in a counterparty's statement.
const trades=['采购','转存','存入','取出','兑换','销售','自用']
const cash=n=>n==null?null:n/100
const method=p=>['微信','支付宝','现金','银行转账','其他'].includes(p)?p:'银行转账'
function tables({rows,party},to,withPictures){
  const full=!party
  const journal=[],payments=[],pictures=[],proofRows=[]
  const proof=(start)=>pictures.length===start?null:{first:start+1,count:pictures.length-start}
  let dueIn=0,dueOut=0,unpriced=0,voids=0
  for(const r of rows){
    const trade=r.t===0||r.t===5,buy=r.t===0
    const pays=r.pays.filter(p=>p.time.slice(0,10)<=to)
    const paid=pays.reduce((s,p)=>s+p.amount,0)
    const gap=r.total==null?null:r.total-paid
    const state=r.voided?'已作废':!trade?'有效':gap==null?'未定价':gap===0?'已结清':gap<0?'多付':buy?'待付':'待收'
    if(r.voided)voids++
    else if(trade){
      if(gap==null)unpriced++
      else if(buy)dueOut+=Math.max(0,gap)
      else dueIn+=Math.max(0,gap)
    }
    const kind=r.transferDirection||(r.direct?'直送采购':trades[r.t])
    const start=pictures.length
    function append(source,part,time){
      if(!withPictures)return
      for(const pic of source.pictures||[]){
        pictures.push(pic)
        proofRows.push([null,'图 '+pictures.length,r.id,kind,r.partner,part,time,pic.type,r.voided?'已作废':'有效'])
      }
    }
    append(r,'业务图片',r.d)
    for(const p of pays){
      const before=pictures.length
      append(p,'第 '+p.sequence+' 笔'+(buy?'付款':'收款'),p.time)
      payments.push([p.time,r.id,proof(before),r.partner,buy?'付款':'收款',cash(p.amount),
        method(buy?p.method:p.to),r.voided?'原单作废':'有效'])
    }
    journal.push([r.d,r.id,proof(start),kind,r.partner,r.type,state,r.w/1000,r.material,
      r.price,cash(r.total),trade?cash(paid):null,!r.voided&&gap!=null?cash(Math.max(0,gap)):null,
      !r.voided&&gap<0?cash(-gap):null,...(full?[r.source,r.destination,r.note]:[])])
  }
  if(!pictures.length)for(const table of [journal,payments])for(const row of table)row.splice(2,1)
  const link=pictures.length?[['凭证图片',18]]:[]
  const summary='所列单据待收 '+cash(dueIn).toFixed(2)+' 元    待付 '+cash(dueOut).toFixed(2)+' 元'+
    (unpriced?'    未定价 '+unpriced+' 笔':'')+(voids?'    作废 '+voids+' 笔不计入待收付':'')
  return [
    {name:'业务流水',summary,rows:journal,cols:[
      ['业务日期',16],['单号',23],...link,['业务',17],['往来方',24],['类型',12],['结算状态',14],['克重（克）',17,3],['料型',12],
      ['单价（元/克）',19,4],['总额（元）',18,2],['已收付（元）',18,2],['待收付（元）',18,2],['多付（元）',16,2],
      ...(full?[['转出 / 扣料卡',23],['转入 / 入库卡',23],['备注',38]]:[])
    ]},
    {name:'收付款明细',summary:'仅列所选业务单据截至期末的收付款，按登记的收付时间排列。',rows:payments.sort((a,b)=>a[0].localeCompare(b[0])),
      cols:[['收付时间',23],['单号',23],...link,['往来方',25],['方向',12],['金额（元）',18,2],['方式',15],['单据状态',16]]},
    ...(pictures.length?[{name:'凭证图片',summary:'可放大查看。按图号或单号对照业务流水，收付款凭证另标注对应笔次。',
      pictures,rows:proofRows,cols:[['凭证预览',53],['图号',12],['单号',23],['业务',17],['往来方',24],['对应记录',20],['业务日期 / 收付时间',25],['图片类型',18],['单据状态',14]]}]:[])
  ]
}

function csv({cols,rows}){
  function field(value,i){
    if(value==null)return ''
    if(typeof value==='number')return value.toFixed(cols[i][2])
    // Quote delimiters and disarm spreadsheet formulas, even after whitespace.
    const s=String(value).replaceAll('"','""')
    return '"'+(/^[\s\p{Cc}\p{Cf}]*[=+\-@＝＋－＠]/u.test(s)?"'":'')+s+'"'
  }
  const line=row=>row.map(field).join(',')
  return strToU8('\ufeff'+[line(cols.map(c=>c[0])),...rows.map(line)].join('\r\n')+'\r\n')
}

// SpreadsheetML with typed numeric cells and literal inline strings. No formulas.
const xml='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const main='http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const office='http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const pkg='http://schemas.openxmlformats.org/package/2006/'
const mime='application/vnd.openxmlformats-officedocument.spreadsheetml.'
const col=i=>String.fromCharCode(65+i)
function cell(ref,v,style){
  if(v==null||v==='')return ''
  const start='<c r="'+ref+'" s="'+style+'"'
  if(typeof v==='number')return start+'><v>'+v+'</v></c>'
  const text=String(v).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g,'')
    .replace(/_x([0-9a-f]{4})_/gi,'_x005F_x$1_').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
  if(text.length>32767)throw Error('cell-limit')
  return start+' t="inlineStr"><is><t xml:space="preserve">'+text+'</t></is></c>'
}
const styles=xml+'<styleSheet xmlns="'+main+'">'+
  '<numFmts count="3">'+[2,3,4].map(n=>'<numFmt numFmtId="'+(162+n)+'" formatCode="#,##0.'+'0'.repeat(n)+'"/>').join('')+'</numFmts>'+
  '<fonts count="4">'+[['243C32',11],['FFFFFF',14],['FFFFFF',11],['255940',11]].map(([color,size],i)=>
    '<font>'+(i?'<b/>':'')+'<sz val="'+size+'"/><color rgb="FF'+color+'"/><name val="Microsoft YaHei"/></font>').join('')+'</fonts>'+
  '<fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>'+
  ['173F33','32715B','E8F2EA'].map(c=>'<fill><patternFill patternType="solid"><fgColor rgb="FF'+c+'"/><bgColor indexed="64"/></patternFill></fill>').join('')+'</fills>'+
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'+
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'+
  '<cellXfs count="7">'+[[0,0,0],[1,2,0],[2,3,0],[3,4,0],[0,0,164],[0,0,165],[0,0,166]].map(([font,fill,fmt])=>
    '<xf numFmtId="'+fmt+'" fontId="'+font+'" fillId="'+fill+'" borderId="0" xfId="0" applyFont="1" applyFill="1" applyNumberFormat="1" applyAlignment="1"><alignment vertical="center"/></xf>').join('')+
  '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>'
// DrawingML anchors use English Metric Units, 9525 per CSS pixel.
function bounds(pic){
  const ratio=Math.min(340/pic.width,462/pic.height,1)
  const width=Math.max(1,Math.round(pic.width*ratio)),height=Math.max(1,Math.round(pic.height*ratio))
  return {width,height,points:Math.max(42,Math.ceil((height+16)*0.75))}
}
function drawing(pictures){
  const ns='http://schemas.openxmlformats.org/drawingml/2006/'
  return xml+'<xdr:wsDr xmlns:xdr="'+ns+'spreadsheetDrawing" xmlns:a="'+ns+'main" xmlns:r="'+office+'">'+pictures.map((pic,i)=>{
    const {width,height}=bounds(pic),n=i+1
    return '<xdr:oneCellAnchor><xdr:from><xdr:col>0</xdr:col><xdr:colOff>76200</xdr:colOff><xdr:row>'+(i+3)+'</xdr:row><xdr:rowOff>76200</xdr:rowOff></xdr:from>'+
      '<xdr:ext cx="'+width*9525+'" cy="'+height*9525+'"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="'+n+'" name="凭证 '+n+'"/>'+
      '<xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill>'+
      '<a:blip r:embed="rId'+n+'"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>'+
      '<xdr:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>'
  }).join('')+'</xdr:wsDr>'
}
function sheet({cols,name,rows,summary,pictures},title){
  const links=[]
  function value(v,j,i){
    const ref=col(j)+(i+4)
    if(j===2&&v?.first){
      links.push('<hyperlink ref="'+ref+'" location="&apos;凭证图片&apos;!A'+(v.first+3)+'"/>')
      return cell(ref,'图 '+v.first+(v.count>1?'–'+(v.first+v.count-1):'')+' ↗',3)
    }
    return cell(ref,v,cols[j][2]?cols[j][2]+2:0)
  }
  if(rows.length>1048573)throw Error('row-limit')
  const end=col(cols.length-1)
  return xml+'<worksheet xmlns="'+main+'" xmlns:r="'+office+'"><sheetViews><sheetView workbookViewId="0"><pane ySplit="3" topLeftCell="A4" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'+
    '<cols>'+cols.map(([,w],i)=>'<col min="'+(i+1)+'" max="'+(i+1)+'" width="'+w+'" customWidth="1"/>').join('')+'</cols>'+
    '<sheetData><row r="1" ht="32" customHeight="1">'+cell('A1',name+'   |   '+title,1)+'</row>'+
    '<row r="2" ht="25" customHeight="1">'+cell('A2',summary,3)+'</row>'+
    '<row r="3" ht="26" customHeight="1">'+cols.map(([v],i)=>cell(col(i)+'3',v,2)).join('')+'</row>'+
    rows.map((row,i)=>'<row r="'+(i+4)+'" ht="'+(pictures?bounds(pictures[i]).points:21)+'" customHeight="1">'+row.map((v,j)=>value(v,j,i)).join('')+'</row>').join('')+
    '</sheetData>'+(pictures?'':'<autoFilter ref="A3:'+end+(rows.length+3)+'"/>')+
    '<mergeCells count="2"><mergeCell ref="A1:'+end+'1"/><mergeCell ref="A2:'+end+'2"/></mergeCells>'+
    (links.length?'<hyperlinks>'+links.join('')+'</hyperlinks>':'')+(pictures?'<drawing r:id="rId1"/>':'')+'</worksheet>'
}
function workbook(pages,title){
  const files={}
  const add=(path,text)=>{files[path]=strToU8(text)}
  const rel=items=>xml+'<Relationships xmlns="'+pkg+'relationships">'+items.map(([kind,target],i)=>
    '<Relationship Id="rId'+(i+1)+'" Type="'+office+'/'+kind+'" Target="'+target+'"/>').join('')+'</Relationships>'
  const paths=pages.map((_,i)=>'worksheets/sheet'+(i+1)+'.xml')
  const types=[['workbook.xml','sheet.main'],['styles.xml','styles'],...paths.map(path=>[path,'worksheet'])]
  const pictures=pages[2]?.pictures
  if(pictures){
    add('xl/worksheets/_rels/sheet3.xml.rels',rel([['drawing','../drawings/drawing1.xml']]))
    add('xl/drawings/drawing1.xml',drawing(pictures))
    add('xl/drawings/_rels/drawing1.xml.rels',rel(pictures.map((pic,i)=>{
      const path='media/proof'+(i+1)+'.jpg'
      files['xl/'+path]=[pic.bytes,{level:0}]
      return ['image','../'+path]
    })))
  }
  add('[Content_Types].xml',xml+'<Types xmlns="'+pkg+'content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'+
    (pictures?'<Default Extension="jpg" ContentType="image/jpeg"/><Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>':'')+
    types.map(([path,type])=>'<Override PartName="/xl/'+path+'" ContentType="'+mime+type+'+xml"/>').join('')+'</Types>')
  add('_rels/.rels',rel([['officeDocument','xl/workbook.xml']]))
  add('xl/workbook.xml',xml+'<workbook xmlns="'+main+'" xmlns:r="'+office+'"><sheets>'+pages.map(({name},i)=>
    '<sheet name="'+name+'" sheetId="'+(i+1)+'" r:id="rId'+(i+1)+'"/>').join('')+'</sheets></workbook>')
  add('xl/_rels/workbook.xml.rels',rel([...paths.map(p=>['worksheet',p]),['styles','styles.xml']]))
  add('xl/styles.xml',styles)
  pages.forEach((page,i)=>add('xl/'+paths[i],sheet(page,title)))
  return zipSync(files,{level:3})
}

export function makeReport({groups,from,to,format,demo,includeImages=false}){
  if(!groups.length||!['xlsx','csv'].includes(format))throw Error('empty')
  const prefix=demo?'示例-':''
  const period=from+'至'+to
  const files={}
  for(const [i,group] of groups.entries()){
    if(!group.rows.length)throw Error('empty')
    const label=group.party||'全账'
    const safe=label.replace(/[\\/:*?"<>|\[\]\p{Cc}\p{Cf}]/gu,'_')
    const pages=tables(group,to,format==='xlsx'&&includeImages)
    const name=prefix+'流水-'+safe+'-'+period+(pages.length===3?'-含图':'')+'.'+format
    const bytes=format==='csv'?csv(pages[0]):workbook(pages,prefix+label+'   |   '+period)
    if(groups.length===1)return {name,bytes}
    files[(i+1)+'-'+name]=bytes
  }
  return {name:prefix+'往来流水-'+period+(format==='xlsx'&&includeImages?'-含图':'')+'.zip',bytes:zipSync(files,{level:format==='csv'?3:0})}
}
