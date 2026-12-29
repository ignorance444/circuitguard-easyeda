import { lstat, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { matchOrder, type Size } from "../config/pcbOrderSchema.ts";
import { projectPath } from "../parser/projectImporter.ts";
import { popularBoards } from "./popularBoards.ts";
import { inspectProject } from "../semantic/inspectBoard.ts";
import { microUsbId, standardMcu } from "./standardPower.ts";

export interface BoardOverrides {
  chipId?:string;
  boardMm?:Size;
  layers?:number;
  voltage?:number;
  assemblyMode?:string;
  usbConnector?:"type-c"|"micro-usb";
  powerLed?:boolean;
  tvs?:boolean;
  regulator?:"ME6211";
  extraHeaders?:string[];
  name?:string;
}

const presets=["ESP32","STM32","RP2040"].flatMap(f=>popularBoards(f)).filter(p=>standardMcu(p.chipQuery));
const names=/^[\w\u4e00-\u9fff-]{1,24}$/;
export function parseBoardMods(text:string):BoardOverrides {
  const s=text.normalize("NFKC").trim().toLowerCase();
  const changes:BoardOverrides={};
  if (/[?？]|吗|能否|是否|为什么|如何|怎么|对比|区别|只查|只看|不要改|别改|先不|不修改|不换|别换|不要换|不要用|不用换|保持不变|先别|不要生成|仅讨论|介绍|解释/.test(s)) return changes;
  const usb=/micro[\s-]*usb|(?:老式)?安卓口|老式安卓|(?:5|五)\s*针(?:母座)?|type[\s-]*c|c口/g;
  const target=[...s.matchAll(usb)].at(-1);
  if (target && !/(?:排针|排母)/.test(s) && !/(?:不要|不用|去掉|移除)\s*$/.test(s.slice(0,target.index)) && (/换|改|用|来|做|整|随便|就行|替|要|装/.test(s) || s===target[0]))
    changes.usbConnector=/^(?:type|c口)/.test(target[0])?"type-c":"micro-usb";
  const size=matchOrder(s).patch.boardMm as Size|undefined;
  if (size && (/板框|板子|尺寸|改成|改为|调到|换成|放大|缩小/.test(s) || /^\d[\d.\s×x*乘m毫米]+$/.test(s)))
    changes.boardMm=size;
  for (const [,action,part] of s.matchAll(/(不要|去掉|移除|取消|删掉|关闭|不用|加上|增加|添加|装上|保留|开启|加)\s*(电源(?:指示)?灯|tvs)/g))
    changes[part==="tvs"?"tvs":"powerLed"]=/^(加|增|添|装|保|开)/.test(action!);
  if (/(?:换|改|用)(?:成|为)?\s*me6211/.test(s)) changes.regulator="ME6211";
  const chip=s.match(/(?:换|改|用)(?:成|为|回)?\s*(?:主控|预设)?\s*(esp32[\w-]*|stm32[\w-]*|rp2040|c\d{4,})/i)?.[1]?.toUpperCase();
  const preset=chip && presets.find(p=>p.chipQuery===chip || p.title.startsWith(chip));
  if (preset) changes.chipId=preset.chipQuery;
  const name=text.normalize("NFKC").match(/(?:(?:板子|工程)(?:名(?:字)?)?(?:叫|命名为)|(?:板子名|工程名|丝印)(?:改为|改成|设为))\s*[“"]?([\w\u4e00-\u9fff-]+)/)?.[1];
  if (name && names.test(name)) changes.name=name;
  return changes;
}

function normalizeSpec(raw:Partial<BoardOverrides>) {
  const preset=presets.find(p=>p.chipQuery===raw.chipId);
  if (!preset || raw.layers!==undefined && raw.layers!==2 || raw.voltage!==undefined && raw.voltage!==3.3 ||
      raw.assemblyMode!==undefined && raw.assemblyMode!=="mixed") return;
  const {width,height}=raw.boardMm ?? preset.boardMm;
  if (![width,height].every(Number.isFinite)) return;
  return {chipId:preset.chipQuery,boardMm:{width,height},layers:2,voltage:3.3,assemblyMode:"mixed",
    usbConnector:raw.usbConnector==="micro-usb"?"micro-usb" as const:"type-c" as const,
    powerLed:raw.powerLed!==false,tvs:raw.tvs!==false,
    extraHeaders:Array.isArray(raw.extraHeaders)?raw.extraHeaders.filter(h=>typeof h==="string"):[],
    name:typeof raw.name==="string" && names.test(raw.name)?raw.name:undefined};
}

// 仅恢复标准模板的构建参数。新工程的器件和几何仍须重新查库。
export async function currentBoard(data:Record<string,unknown>,history:string[]) {
  const metadata=data.mcuSpec;
  const recent=history.slice().reverse().map(line=>line.match(/已保存到\s*\x60([^\x60]+)\x60/)?.[1]).find(Boolean);
  const saved=metadata && typeof metadata==="object" ? normalizeSpec(metadata) : undefined;
  if (!data.projectDir && saved) return saved;
  const input=data.projectDir ?? recent;
  if (!input) return;
  const dir=await projectPath(input);
  for (const file of [join(dir,"board-spec.json"),join(dirname(dir),"board-spec.json"),join(dir,"design.json"),join(dirname(dir),"design.json")]) {
    const stat=await lstat(file).catch(()=>undefined);
    if (!stat?.isFile() || stat.size>2_000_000) continue;
    const d=await readFile(file,"utf8").then(s=>JSON.parse(s)).catch(()=>undefined);
    if (!d) continue;
    if (!file.endsWith("design.json")) return normalizeSpec(d);
    if (!Array.isArray(d.parts) || !d.board) continue;
    const parts=new Map<string,string>(d.parts.map((p:{id:string;supplierId:string})=>[p.id,p.supplierId]));
    const chipId=parts.get("U1");
    if (!chipId || !standardMcu(chipId) || d.name!=="MCU_"+chipId) continue;
    const mm=(mil:number)=>Math.round(mil*.0254*10)/10;
    const standard=parts.has("USB1");
    if (standard && !["C165948",microUsbId].includes(parts.get("USB1")!)) continue;
    return normalizeSpec({chipId,layers:d.board.layers,
      boardMm:{width:mm(d.board.width),height:mm(d.board.height)},
      powerLed:!standard || parts.has("LED_PWR"),tvs:!standard || parts.has("D1"),
      usbConnector:parts.get("USB1")===microUsbId?"micro-usb":"type-c"});
  }
  if (saved) return saved;
  // 单独拷出的 .eprj3 目录没有旁文件，只识别已知标准模板。
  const pcb=await inspectProject(dir);
  const ids=new Map(pcb.components.map(c=>[c.designator,c.properties.key.supplierId]));
  const chipId=ids.get("U1"), usb=ids.get("USB1"), size=pcb.estimatedBoardMm;
  if (!chipId || !standardMcu(chipId) || !size || pcb.pcbCount!==1 ||
      ids.get("U_REG")!=="C2891839" || (usb!==microUsbId && usb!=="C165948")) return;
  return normalizeSpec({chipId,layers:pcb.stackup.filter(l=>l.kind==="copper").length,
    boardMm:{width:Math.round(size.width*10)/10,height:Math.round(size.height*10)/10},
    usbConnector:usb===microUsbId?"micro-usb":"type-c",powerLed:ids.has("LED_PWR"),tvs:ids.has("D1"),
    name:pcb.name==="MCU_"+chipId?undefined:pcb.name});
}
