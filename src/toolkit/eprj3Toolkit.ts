import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { mcuStarter } from "./mcuStarterBuilder.ts";
import { datasheet } from "../cli/libraryLookup.ts";
import { annotateReserved } from "./intentionalPins.ts";
import { addGroundPlanes } from "./groundPlane.ts";

import { createBoardDirectory, validateGeneratedProject, type ArchiveOptions } from "./boardArchive.ts";
export { defaultOutputRoot, validateOutputRoot } from "./boardArchive.ts";

const root = fileURLToPath(new URL("../../",import.meta.url));
const vendor = join(root,"vendor","easyeda-eprj3-skill");
type Script = "intake" | "build" | "netlist" | "erc" | "drc" | "padcheck";

async function run(script:Script, args:string[], signal?:AbortSignal, writable?:string) {
  signal?.throwIfAborted();
  try {
    const {stdout} = await promisify(execFile)(process.execPath,[
      Number(process.versions.node.split(".")[0])>=23 ? "--permission" : "--experimental-permission", "--allow-fs-read="+vendor,
      ...args.filter(a=>/^[a-z]:[\\/]|^\//i.test(a)).map(a=>"--allow-fs-read="+a),
      ...(writable ? ["--allow-fs-read="+writable,"--allow-fs-write="+writable] : []),
      join(vendor,"scripts",script+".js"), ...args
    ],{cwd:writable ?? vendor, windowsHide:true, timeout:45000, maxBuffer:8*1024*1024,signal,
      env:{...process.env,ELECTRON_RUN_AS_NODE:"1",NODE_OPTIONS:""}});
    return stdout.trim();
  } catch (err) {
    signal?.throwIfAborted();
    const e = err as Error & {stderr?:string; stdout?:string; killed?:boolean; code?:number};
    // 三个核验脚本发现设计错误时也退出 1。仅在报告确实含错误时交给上层汇总。
    if (e.code===1 && args.includes("--json") && e.stdout && ["erc","drc","padcheck"].includes(script)) {
      try {
        const {errors} = JSON.parse(e.stdout);
        if (Array.isArray(errors) ? errors.length : errors>0) return e.stdout;
      } catch { /* 损坏的输出按执行失败报告 */ }
    }
    throw new Error(script+".js 执行失败"+(e.killed ? "（超时或输出过大）" : "")+"\n"+
      (e.stderr || "").slice(-2000)+"\n"+(e.stdout || e.message).slice(-3000));
  }
}

function report(script:string, raw:string) {
  try { return JSON.parse(raw); }
  catch { throw new Error(script+" 未返回有效 JSON\n"+raw.slice(0,2000)); }
}

export async function intakeCheck(file:string, signal?:AbortSignal) {
  return report("intake",await run("intake",["check","--req",resolve(file),"--json"],signal));
}

// 只接受声明式设计。禁用客户端库、生成器入口和自定义输出路径。
type Starter = ReturnType<typeof mcuStarter> & {preserveBlankValues?:ReadonlySet<string>};
export function parseDesign(raw:string, device?:Starter["device"], companions:Starter["device"][]=[]) {
  const d = report("design.json",raw.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi,""));
  function check(item:unknown,depth=0) {
    if (depth>30) throw new Error("设计嵌套过深。");
    if (item && typeof item==="object") {
      for (const [key,value] of Object.entries(item)) {
        if (key==="verifiedAttributes" || key==="mountingHoles") throw new Error("器件属性须由嘉立创 CLI 核验。");
        if (/^(?:__proto__|prototype|constructor|libraryRef|libraryEntry|ic|units|auto|rules)$/i.test(key))
          throw new Error("不允许使用设计字段 "+key);
        check(key,depth+1);
        check(value,depth+1);
      }
    } else if (typeof item==="string" && (/[\\/*?"<>|\x00-\x1f]|\.\.|[. ]$/.test(item) ||
      /^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(item))) {
      throw new Error("设计中包含不安全的文件名或路径。");
    }
  }
  if (!d || !Array.isArray(d.parts) || !d.parts.length || d.parts.length>200 ||
      !d.sch?.place || !d.pcb?.place || !Array.isArray(d.pcb.tracks) || !d.pcb.tracks.length ||
      (d.pcb.mode && d.pcb.mode!=="routed") || ![1,2].includes(d.board?.layers))
    throw new Error("需要完整的电路设计（直插/贴片/混装）、原理图布局、板框及已布线 PCB。");
  const {name,parts,board,sch,pcb,powers,nets,expect} = d;
  const safe = {name,parts,board,sch,pcb,powers,nets,expect,blocks:companions.length ? d.blocks : undefined};
  check(safe);
  for (const part of parts) {
    // 模型只能传字符串。JSON 内的来源声明不能自行授予多脚芯片权限。
    if (part.verifiedSource || part.symbol?.raw || /^(U|IC)\d/i.test(part.id) ||
        part.symbol?.pins?.length>4 || part.footprint?.pads?.length>4) {
      const source=part.id==="U1" || device?.supplierId==="C2883737" && /^J[23]$/.test(part.id)
        ? device : companions.find(d=>d.supplierId===part.supplierId);
      if (!device || !source || part.verifiedSource!=="lceda-cli" || part.supplierId!==source.supplierId ||
          part.symbol?.pins?.length!==source.pinCount || part.footprint?.pads?.length!==source.padCount ||
          part.footprint?.name!==source.footprintTitle)
        throw new Error("芯片引脚和封装须由嘉立创 CLI 核验。");
    }
    if (!Array.isArray(part?.footprint?.pads) || !part.footprint.pads.length ||
        !part.footprint.pads.every((p:unknown)=>{
          if (!Array.isArray(p) || !Number.isFinite(p[3]) || p[3]<=0 || !Number.isFinite(p[4]) || p[4]<=0) return false;
          const drill = p[5];
          return drill===undefined || drill===0 || (Number.isFinite(drill) && drill>0 && drill<Math.min(p[3],p[4]));
        }))
      throw new Error("封装焊盘尺寸无效：宽高须大于 0，贴片焊盘钻孔填 0，直插焊盘钻孔须大于 0 且小于焊盘尺寸。");
    for (const key of [name,part.id,part.footprint.name,part.symbol?.name ?? part.symbol]) {
      if (typeof key!=="string" || !/^[\w.\u4e00-\u9fff-]{1,80}$/.test(key)) throw new Error("工程或器件名称不安全。");
    }
  }
  if (!Array.isArray(sch.wires) || !sch.wires.length || parts.some((p:{id:string;pins?:object})=>
      !p.pins || !Object.keys(p.pins).length || !Array.isArray(sch.place[p.id]) || !Array.isArray(pcb.place[p.id])))
    throw new Error("需要明确每个器件的引脚网络、原理图和 PCB 坐标及 sch.wires 连线。");
  return safe;
}

export async function buildProject(raw:string|Starter, signal?:AbortSignal, outputRoot?:string, options?:ArchiveOptions) {
  const companions=typeof raw!=="string" && "companions" in raw ? raw.companions : [];
  const design = typeof raw==="string" ? parseDesign(raw) : parseDesign(raw.raw,raw.device,companions);
  // 链接只作为 DEVICE 属性写入，不能由设计 JSON 注入或用于构建路径。
  if (typeof raw!=="string") {
    const devices=[raw.device,...companions];
    // 仅内部核验模板使用细间距工艺，外部 JSON 仍不接受 rules。
    if (companions.length) design.pcb.rules={clearance:6,trackWidth:8};
    for (const part of design.parts) {
      const d=devices.find(d=>d.supplierId===part.supplierId);
      if (!d) continue;
      if (d.mountingHoles) part.footprint.mountingHoles=d.mountingHoles;
      const value=raw.preserveBlankValues?.has(part.id)?undefined:d.attributes?.Value;
      part.verifiedAttributes=Object.fromEntries(Object.entries({...d.attributes,Value:value,
        Name:value || d.manufacturerId,
        Manufacturer:d.manufacturer,"Manufacturer Part":d.manufacturerId,Supplier:d.supplier,
        "Supplier Part":d.supplierId,Datasheet:datasheet(d.datasheetUrl),"3D Model Title":d.model3D,
      }).filter(([,v])=>typeof v==="string" && v));
    }
  }
  if (!design.name) throw new Error("需要工程名称。");
  signal?.throwIfAborted();
  const {dir,meta}=await createBoardDirectory(outputRoot,design,options);
  const file = join(dir,"design.json"), projectDir = join(dir,"project");
  try {
    signal?.throwIfAborted();
    await writeFile(file,JSON.stringify(design,null,2),{flag:"wx"});
    if (typeof raw!=="string") await writeFile(join(dir,"library.json"),JSON.stringify(raw.device,null,2),{flag:"wx"});
    if (companions.length) await writeFile(join(dir,"companions.json"),JSON.stringify(companions,null,2),{flag:"wx"});
    const log = await run("build",["--design",file,"--dir",projectDir,"--report",join(dir,"build.json")],signal,dir);
    if(typeof raw!=="string" && companions.length) {
      const codes=new Map<string,string>(design.parts.map((p:{id:string;supplierId:string})=>[p.id,p.supplierId]));
      await annotateReserved(projectDir,raw.expected,codes,[raw.device,...companions]);
      if(codes.get("U1")==="C3013945" || ["C718237","C718241","C2883729"].includes(codes.get("J1")??""))
        await addGroundPlanes(projectDir,design.board);
    }
    await writeFile(join(dir,"board-meta.json"),JSON.stringify(meta,null,2),{flag:"wx"});
    return {projectDir,file,log,meta};
  } catch (e) {
    throw new Error("构建目录 "+dir+"\n"+(e as Error).message);
  }
}

async function verify(script:"erc"|"drc"|"padcheck",dir:string,file?:string,signal?:AbortSignal) {
  return report(script,await run(script,["--dir",resolve(dir),...(file?["--design",resolve(file)]:[]),
    ...(script==="drc"?["--routed"]:[]),"--json"],signal));
}
export const runLocalDrc = (dir:string,file?:string,signal?:AbortSignal)=>verify("drc",dir,file,signal);
export const runLocalErc = (dir:string,file?:string,signal?:AbortSignal)=>verify("erc",dir,file,signal);
export const runPadCheck = (dir:string,signal?:AbortSignal)=>verify("padcheck",dir,undefined,signal);
export async function runNetlistAudit(dir:string,file?:string,signal?:AbortSignal,outputRoot?:string) {
  if (!file) return report("netlist",await run("netlist",["--dir",resolve(dir),"--json"],signal));
  const parent=await validateGeneratedProject(dir,file,outputRoot);
  const dest = join(parent,"audit.json");
  await writeFile(dest,"",{flag:"wx"});
  await run("netlist",["--dir",resolve(dir),"--design",resolve(file),"--audit",dest],signal,parent);
  const audit = report("netlist",await readFile(dest,"utf8")).mechanical;
  if (!audit?.ok || !audit.specAvailable || !audit.netcheck?.match || !audit.diff?.ok)
    throw new Error("网表比对失败\n"+JSON.stringify(audit).slice(0,2000));
  return audit;
}
