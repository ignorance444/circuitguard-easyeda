import { directory as zipEntries } from "../parser/epro2Reader.ts";
import { inspectProject, type BoardSnapshot } from "../semantic/inspectBoard.ts";
import {managedPlanes} from "../toolkit/groundPlane.ts";
import { runBoardSimulation } from "../sim/boardSimulator.ts";
import { runDrcOnTempCopy, runFormatAudit, type ExpectedBoard } from "./drcRunner.ts";
import type { EdaManager } from "./edaManager.ts";

// 只允许固定 API 和本次检查过的 PCB，禁止把工程文本拼进执行脚本。
const exportCode = `
const current=await eda.dmt_SelectControl.getCurrentDocumentInfo();
if (!current?.tabId) throw Error("无法确认 PCB 标签页");
await verify(pcb,current.tabId);
requireApi("pcb_ManufactureData.getGerberFile","pcb_ManufactureData.getPickAndPlaceFile","pcb_ManufactureData.getBomFile");
let size=0;
async function encode(file) {
  if(!file?.size || (size+=file.size)>9*1024*1024) throw Error("制造文件为空或超过 9 MB");
  const bytes=new Uint8Array(await file.arrayBuffer());
  let raw="";
  for(let i=0;i<bytes.length;i+=8192) raw+=String.fromCharCode(...bytes.subarray(i,i+8192));
  await verify(pcb,current.tabId);
  return btoa(raw);
}
const api=eda.pcb_ManufactureData;
const gerber=await encode(await api.getGerberFile());
const placement=await encode(await api.getPickAndPlaceFile("PickAndPlace","xlsx","mm"));
const bom=await encode(await api.getBomFile("BOM","xlsx"));
return {gerber,placement,bom};
`;

type Files={gerber:string;placement:string;bom:string};
function unpack(payload:string):Map<string,string> {
  if(typeof payload!=="string" || payload.length>13*1024*1024) throw Error("未取得有效的制造文件。");
  try {
    const files=zipEntries(Buffer.from(payload,"base64"));
    return new Map(files.map(e=>[e.name,e.read().toString("utf8")]));
  } catch { throw Error("制造文件 ZIP 目录、内容或校验和无效。"); }
}

// 本机专业版使用共享字符串的 XLSX。格式改变时停止，避免空表或错误的板版次被交付。
function assemblyRefs(data:string, column:string) {
  const files=unpack(data);
  const strings=Array.from((files.get("xl/sharedStrings.xml")??"").matchAll(/<si><t[^>]*>([^<]*)<\/t><\/si>/g),m=>m[1]!);
  const rows=files.get("xl/worksheets/sheet1.xml")??"";
  const cell=new RegExp('<c r="'+column+'[0-9]+" t="s"><v>([0-9]+)</v></c>',"g");
  const refs=Array.from(rows.matchAll(cell),m=>strings[Number(m[1])]??"");
  if(!files.has("xl/workbook.xml") || refs.shift()!=="Designator" || !refs.length)
    throw Error("无法确认坐标表或 BOM 的位号列。");
  return refs.flatMap(s=>s.split(",").map(ref=>ref.trim())).sort();
}

export function validateManufacturing(files:Files,board:BoardSnapshot) {
  const gerber=unpack(files.gerber);
  const layer=(ext:string)=>{
    const found=[...gerber].filter(([name])=>name.endsWith("."+ext));
    if(found.length!==1 || !found[0]![1].includes("M02*")) throw Error("缺失或不完整的制造层 "+ext);
    return found[0]![1];
  };
  for(const ext of ["GTL","GBL","GTS","GBS"]) layer(ext);
  if(managedPlanes(board)) for(const ext of ["GTL","GBL"]) {
    const raw=layer(ext);
    const regions=raw.match(/G36\*/g)?.length;
    if(!regions || regions!==raw.match(/G37\*/g)?.length)
      throw Error(ext+" 未检测到闭合的填铜区域，暂停导出。");
  }
  const outline=layer("GKO");
  const points=Array.from(outline.matchAll(/G01X(-?\d+)Y(-?\d+)D0[12]\*/g),m=>[Number(m[1])/1e5,Number(m[2])/1e5]);
  const size=board.estimatedBoardMm;
  const span=(a:number[])=>Math.max(...a)-Math.min(...a);
  if(!size || !outline.includes("%FSLAX45Y45*%") || !outline.includes("%MOMM*%") || points.length!==5 ||
    String(points[0])!==String(points[4]) || Math.abs(span(points.map(p=>p[0]!))-size.width)>.02 ||
    Math.abs(span(points.map(p=>p[1]!))-size.height)>.02) throw Error("无法确认矩形 Gerber 板框与当前工程尺寸一致。");
  const drill=gerber.get("Drill_PTH_Through.DRL")??"";
  const count=(drill.match(/^X-?[\d.]+Y-?[\d.]+/gm)??[]).length;
  const expected=board.vias.length+board.pads.filter(p=>"drill" in p && p.drill).length;
  if(!drill.includes("METRIC") || !drill.includes("M30") || !count || count!==expected)
    throw Error("钻孔数量与焊盘、过孔记录不符，暂停导出。");
  const refs=board.components.map(c=>c.designator).sort();
  if(JSON.stringify(assemblyRefs(files.placement,"A"))!==JSON.stringify(refs) ||
     JSON.stringify(assemblyRefs(files.bom,"D"))!==JSON.stringify(refs))
    throw Error("坐标表或 BOM 与本版 PCB 的位号不一致。");
  return {size,parts:refs.length,drills:count,entries:[...gerber.keys()]};
}

export async function exportManufacturing(dir:string,uuid?:string,manager?:EdaManager,
  onCheck?:(report:{format:Awaited<ReturnType<typeof runFormatAudit>>;report:Awaited<ReturnType<typeof runDrcOnTempCopy>>})=>void) {
  const board=await inspectProject(dir,uuid);
  if(board.readOnly || board.pcbCount!==1 || board.stackup.filter(l=>l.kind==="copper").length!==2 ||
    !board.components.length || board.components.some(c=>!c.designator || c.properties.basic.addIntoBom===false) ||
    board.holes.length || board.slots.length)
    throw Error("当前支持单 PCB 双层矩形板，需全量装配、无独立孔槽。");
  const simulation=await runBoardSimulation(dir,board.uuid);
  if(simulation.status==="fail") throw Error("功能预检失败，暂停导出。"+simulation.checks.filter(c=>c.status==="fail").map(c=>c.detail).join(" "));
  const format=await runFormatAudit(dir);
  if(!format.ok || !format.files.some(f=>/\.esch2$/i.test(f.file)) || !format.files.some(f=>/\.epcb2$/i.test(f.file)))
    throw Error("原理图或 PCB 格式未通过，暂停导出。");
  const expected:ExpectedBoard=board.components.map(c=>{
    const pads=board.pads.filter(p=>p.componentId===c.id);
    const pins=Object.fromEntries(pads.map(p=>[p.padNumber,p.net || "NC"]));
    if(!pads.length || pads.some(p=>!p.padNumber || pins[p.padNumber]!==(p.net||"NC"))) throw Error("无法核对焊盘 "+c.designator);
    return {id:c.designator!,pins,padCount:pads.length};
  });
  let result:(Files & ReturnType<typeof validateManufacturing> & {pcbUuid:typeof board.uuid;ercWarnings:number;simulation:string})|undefined;
  const report=await runDrcOnTempCopy(dir,manager,undefined,expected,async(invoke,{erc,sync,drc})=>{
    if(!erc.length || erc.some(c=>c.error || !c.problems?.every(p=>(p as {type?:string})?.type==="warn")) ||
       !sync.ok || drc.error || drc.uuid!==board.uuid || drc.problems?.length!==0)
      throw Error("ERC、网表回读或 DRC 未通过，暂停导出。"+(sync.error??drc.error??""));
    const files=await invoke(exportCode) as Files;
    const info=validateManufacturing(files,board);
    result={...files,...info,pcbUuid:board.uuid,ercWarnings:erc.reduce((n,c)=>n+c.problems!.length,0),simulation:simulation.summary};
  });
  onCheck?.({format,report});
  if(!result) throw Error("未取得制造文件。");
  return result;
}
