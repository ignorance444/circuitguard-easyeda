import { execFile } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const root = fileURLToPath(new URL("../../",import.meta.url));
const vendor = join(root,"vendor","easyeda-eprj3-skill");
const output = join(root,"CircuitGuard-Projects");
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
    const e = err as Error & {stderr?:string; stdout?:string; killed?:boolean};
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
export function parseDesign(raw:string) {
  const d = report("design.json",raw.trim().replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi,""));
  function check(item:unknown,depth=0) {
    if (depth>30) throw new Error("设计嵌套过深。");
    if (item && typeof item==="object") {
      for (const [key,value] of Object.entries(item)) {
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
      !d.sch?.place || !d.pcb?.place || !d.pcb.tracks?.length ||
      (d.pcb.mode && d.pcb.mode!=="routed") || ![1,2].includes(d.board?.layers))
    throw new Error("需要完整的电路设计（直插/贴片/混装）、原理图布局、板框及已布线 PCB。");
  const {name,parts,board,sch,pcb,powers,nets,expect} = d;
  const safe = {name,parts,board,sch,pcb,powers,nets,expect};
  check(safe);
  for (const part of parts) {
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
  return safe;
}

export async function buildProject(raw:string, signal?:AbortSignal) {
  const design = parseDesign(raw);
  if (!design.name) throw new Error("需要工程名称。");
  signal?.throwIfAborted();
  await mkdir(output,{recursive:true});
  if ((await lstat(output)).isSymbolicLink() || relative(output,await realpath(output)))
    throw new Error("输出目录不能是链接。");
  const dir = await mkdtemp(join(output,"Board-"));
  const file = join(dir,"design.json"), projectDir = join(dir,"project");
  await writeFile(file,JSON.stringify(design,null,2),{flag:"wx"});
  try {
    const log = await run("build",["--design",file,"--dir",projectDir,"--report",join(dir,"build.json")],signal,dir);
    return {projectDir,file,log};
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
export async function runNetlistAudit(dir:string,file?:string,signal?:AbortSignal) {
  if (!file) return report("netlist",await run("netlist",["--dir",resolve(dir),"--json"],signal));
  const parent = dirname(resolve(dir));
  if (dirname(parent)!==output || relative(parent,await realpath(parent)))
    throw new Error("网表比对报告只能写入独立生成目录。");
  const dest = join(parent,"audit.json");
  await writeFile(dest,"",{flag:"wx"});
  await run("netlist",["--dir",resolve(dir),"--design",resolve(file),"--audit",dest],signal,parent);
  const audit = report("netlist",await readFile(dest,"utf8")).mechanical;
  if (!audit?.ok || !audit.specAvailable || !audit.netcheck?.match || !audit.diff?.ok)
    throw new Error("网表比对失败\n"+JSON.stringify(audit).slice(0,2000));
  return audit;
}
