import {readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {formatValidate} from "./lcedaCli.ts";

const pcbPath=(dir:string)=>join(dir,"pcb","PCB1.epcb2");
type Plane={layer:number;id:string;regions:number};
type Capture={copper?:Plane[]};
const fills=new WeakMap<Capture,string[]>();

// 固定代码，只重建本工具标名的双面覆铜。任一层失败时导出和候选发布均停止。
export const rebuildCode = `
const borders=await eda.pcb_PrimitivePour.getAll();
const copper=[];
if(borders.length!==2) throw Error("双面地铜边界数量不符");
for(const layer of [1,2]){
  const item=borders.find(p=>p.getState_Layer()===layer && p.getState_Net()==="GND" &&
    p.getState_PourName()==="CG_GND_"+layer && !p.getState_PreserveSilos());
  if(!item) throw Error("缺少 GND 覆铜边界 "+layer);
  const result=await item.rebuildCopperRegion();
  if(!result || result.getState_PourPrimitiveId()!==item.getState_PrimitiveId() ||
     result.getState_Net()!=="GND" || result.getState_Layer()!==layer)
    throw Error("无法确认 GND 填充层 "+layer);
  copper.push({layer,id:item.getState_PrimitiveId()});
}
if(!await eda.pcb_Document.save()) throw Error("未能保存铺铜副本");
return copper;
`;

export async function copperRequested(dir:string) {
  const source=await readFile(pcbPath(dir),"utf8").catch((e:NodeJS.ErrnoException)=>{
    if(e.code==="ENOENT")return ""; throw e;
  });
  return source.includes('"type":"POUR"') && source.includes('"CG_GND_');
}

export async function captureCopper(dir:string,report:Capture,planes:unknown) {
  if(!Array.isArray(planes) || planes.length!==2) throw Error("未收到双层地铜数据。");
  const saved=await readFile(pcbPath(dir),"utf8");
  const lines:string[]=[];
  const records=new Map<string,string>();
  for(const line of saved.split(/\r?\n/)) {
    if(!line.startsWith('{"type":"POURED"'))continue;
    const header=JSON.parse(line.slice(0,line.indexOf("||")));
    const [kind,id]=JSON.parse(header.id);
    if(kind==="POURED") records.set(id,line);
  }
  report.copper=planes.map(({layer,id},i)=>{
    const line=records.get(id);
    if(layer!==i+1 || !line || !/^[a-f\d]{16}$/i.test(id)) throw Error("未取得已保存的填铜图元。");
    const data=JSON.parse(line.slice(line.indexOf("||")+2).replace(/\|$/,""));
    const regions=data.pourFill?.filter((p:{fill:boolean;path?:unknown[][]})=>p.fill && p.path?.[0]?.length).length;
    if(!regions)throw Error("覆铜为空，已暂停生成。");
    lines.push(line);
    return {layer,id,regions};
  });
  fills.set(report,lines);
}

// 只在新建候选目录调用。绝不把编辑器保存的其他变动从检查副本带回原件。
export async function saveCandidateCopper(dir:string,report:Capture) {
  const lines=fills.get(report);
  if(!lines || !report.copper) return false;
  const path=pcbPath(dir),text=await readFile(path,"utf8");
  if(text.includes('"type":"POURED"') || !report.copper.every(p=>text.includes('"id":"'+p.id+'"')))
    throw Error("候选工程与地铜复验结果不匹配。");
  const result=text.trimEnd()+"\n"+lines.join("\n")+"\n";
  await writeFile(path,result);
  if(!(await formatValidate(path)).value.ok)throw Error("填充后的 PCB 格式未通过。");
  fills.delete(report);
  return true;
}
