import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseDocumentFile } from "../parser/recordParser.ts";
import type { LibraryDevice } from "../cli/libraryLookup.ts";
import type { ExpectedBoard } from "../cli/drcRunner.ts";

const ncStyle={rotation:null,color:null,fontFamily:null,fontSize:null,fontWeight:null,
  italic:null,underline:null,align:null,keyVisible:null,valueVisible:null,fillColor:null};

// 专业版 4.1.140 保存时会省略 NC 标记的空显示字段。仅给已有标记补默认值，禁止创建新标记。
export function restoreNcStyle(text:string) {
  let count=0;
  const output=text.replace(/^[^\r\n]+/gm,line=>{
    if(!line.includes('"NO_CONNECT"')) return line;
    const split=line.indexOf("||");
    if(split<1) return line;
    const head=line.slice(0,split),trail=line.endsWith("|")?"|":"";
    const fields=line.slice(split+2,trail?-1:undefined);
    const h=JSON.parse(head),p=JSON.parse(fields);
    if(h.type!=="ATTR" || p?.key!=="NO_CONNECT" || p.value!=="yes" ||
       typeof p.parentId!=="string" || !p.parentId.includes("-") || ![p.x,p.y].every(Number.isFinite)) return line;
    const missing=Object.keys(ncStyle).filter(k=>!Object.hasOwn(p,k));
    if(!missing.length) return line;
    count++;
    // 保持现有字段的字面值和精度，避免重新序列化坐标或长 ID。
    return head+"||"+fields.replace(/}\s*$/,end=>","+missing.map(k=>JSON.stringify(k)+":null").join(",")+end)+trail;
  });
  return {output,count};
}

// 仅标记内部模板有意保留的引脚。严禁按 ERC 报告批量豁免，尤其不能豁免缺少供电的主控。
function reserved(code:string, name:string) {
  if(code==="C2757850")return name==="NC";
  if(code==="C82227")return name==="NC" || name==="EP";
  if(code==="C3013945" || code==="C2973652") return /^(?:IO\d+|NC)$/i.test(name);
  if(code==="C8734") return /^P[A-D]\d+(?:[-(/]|$)/i.test(name);
  if(code==="C165948") return /^(?:SBU[12]|D[PN+-][12]?)$/i.test(name);
  if(code==="C2688802") return /^(?:ID|D[+-])$/i.test(name);
  return /^(?:C718237|C2883729)$/.test(code) && /^\d+$/.test(name);
}

export async function annotateReserved(projectDir:string, expected:ExpectedBoard,
  codes:Map<string,string>,devices:LibraryDevice[]) {
  const requests=expected.flatMap(part=>{
    const code=codes.get(part.id);
    const device=devices.find(d=>d.supplierId===code);
    return (device?.symbol.pins??[]).filter(p=>part.pins[p.pinNumber]==="NC" && reserved(code!,p.pinName))
      .map(p=>({ref:part.id,num:p.pinNumber}));
  });
  if(!requests.length) return;
  const file=join(projectDir,"sch","Schematic1","P1.esch2");
  const text=await readFile(file,"utf8");
  const {documents}=parseDocumentFile(text,file);
  const page=documents.at(-1);
  if(page?.docType!=="SCH_PAGE" || documents.filter(d=>d.docType==="SCH_PAGE").length!==1)
    throw Error("空接标记仅支持单张原理图。");
  type Fields={key?:string;value?:string;parentId?:string;rotation?:number;x?:number;y?:number};
  const fields=(r:{payload:unknown})=>(r.payload??{}) as Fields;
  const records=page.records;
  let ticket=records.reduce((t,r)=>Math.max(t,r.ticket??0),0);
  const lines=requests.map(({ref,num},i)=>{
    const attr=records.find(r=>r.type==="ATTR" && fields(r).key==="Designator" && fields(r).value===ref);
    const id=attr && fields(attr).parentId;
    const instance=records.find(r=>r.type==="COMPONENT" && r.id===id);
    const symbol=records.find(r=>r.type==="ATTR" && fields(r).key==="Symbol" && fields(r).parentId===id);
    const def=symbol && documents.find(d=>d.docType==="SYMBOL" && d.uuid===fields(symbol).value);
    const number=def?.records.find(r=>r.type==="ATTR" && fields(r).key==="Pin Number" && String(fields(r).value)===num);
    const pin=number && def!.records.find(r=>r.type==="PIN" && r.id===fields(number).parentId);
    if(!id || !instance || !pin || fields(instance).rotation!==0) throw Error("无法定位预留脚 "+ref+"."+num);
    const x=fields(instance).x!+fields(pin).x!,y=-(fields(instance).y!+fields(pin).y!);
    if(!Number.isFinite(x+y)) throw Error("预留脚坐标无效");
    // 与专业版 sch_PrimitivePin.modify(noConnected) 保存的实例路径及坐标一致。
    const payload={parentId:id+"-"+pin.id,key:"NO_CONNECT",value:"yes",x,y,zIndex:10+i,
      yAxisDirection:"up",...ncStyle};
    return JSON.stringify({type:"ATTR",ticket:++ticket,id:randomBytes(8).toString("hex")})+"||"+JSON.stringify(payload)+"|";
  });
  await writeFile(file,text.trimEnd()+"\n"+lines.join("\n")+"\n");
}
