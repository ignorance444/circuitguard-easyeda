import { lstat, mkdir, readFile, readdir, realpath, rename, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { popularBoards } from "./popularBoards.ts";
import { microUsbId } from "./standardPower.ts";
import { listSessions } from "../cli/lcedaCli.ts";

const root = fileURLToPath(new URL("../../",import.meta.url));
export const defaultOutputRoot = join(root,"CircuitGuard-Projects");

// 自选目录必须已存在。逐级检查链接（包括 Windows 目录联接），只允许在默认位置创建目录。
export async function validateOutputRoot(input:unknown = defaultOutputRoot) {
  if (typeof input!=="string" || !isAbsolute(input) || /[\x00-\x1f*?]|(?:^|[\\/])\.\.(?:[\\/]|$)/.test(input) ||
      (process.platform==="win32" && (!/^[a-z]:[\\/]/i.test(input) || /[:<>|"]|[. ](?:[\\/]|$)/.test(input.slice(2)))))
    throw new Error("保存位置必须是安全的本机绝对路径。");
  const dir = resolve(input);
  if (dirname(dir)===dir || /(?:^|[\\/])(?:LaserTimer-555-V1|video-shoot)(?:[\\/]|$)/i.test(dir))
    throw new Error("不能保存到根目录或受保护的比赛目录。");
  for (let current=dir; dirname(current)!==current; current=dirname(current)) {
    const stat = await lstat(current).catch((error:NodeJS.ErrnoException)=>{
      if (error.code==="ENOENT" && current===defaultOutputRoot && dir===current) return;
      throw new Error("保存位置不可访问，请重新选择已有目录。");
    });
    if (!stat) continue;
    if (stat.isSymbolicLink() || !stat.isDirectory() || relative(current,await realpath(current)))
      throw new Error("保存位置必须是目录，不能是链接或经过链接。");
  }
  return dir;
}

const families = ["ESP32-S3","ESP32","STM32F103C8T6","RP2040","555 定时","电源指示","其他"];
const folder = (family:string)=>family==="其他" ? "其他板卡" : family.replaceAll(" ","");
const categories = families.map(folder);
const presets = ["ESP32","STM32","RP2040","555","电源指示"].flatMap(q=>popularBoards(q));
const legacy = /^Board-[\w-]{6}$/;
const versioned = /^([\w\u4e00-\u9fff-]{1,48})_v([1-9]\d{0,8})(?:_(?:TypeC|MicroUSB|直插|贴片))?_\d{8}-\d{4}$/;
const unsafe = /[\\/:]|\.\.|^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i;

function safeName(value:string) {
  if (!value || unsafe.test(value)) throw Error("工程名称不安全。");
  const name=value.replace(/[^\w\u4e00-\u9fff-]+/g,"_").slice(0,48);
  if (unsafe.test(name)) throw Error("工程名称不安全。");
  return name;
}

type Design = {
  name?:string; title?:string; family?:string; chipId?:string; voltage?:number;
  connector?:string; usbConnector?:string; createdAt?:string;
  board?:{width:number;height:number;layers:number};
  boardMm?:{width:number;height:number}; layers?:number;
  parts?:{id:string;value?:string;supplierId?:string}[];
};
export type ArchiveOptions = {voltage?:unknown; parentDir?:string};
function describe(d:Design, date:Date, options:ArchiveOptions={}) {
  const part=(id:string)=>Array.isArray(d.parts) ? d.parts.find(p=>p?.id===id) : undefined;
  const name=typeof d.name==="string" ? d.name : "";
  const chip=part("U1"), usb=part("USB1");
  const chipId=chip?.supplierId ?? d.chipId ?? name.match(/^MCU_(C\d+)$/)?.[1];
  const preset=presets.find(p=>p.id.replaceAll("-","_")===name || chipId===p.chipQuery && !p.id.endsWith("-socket"));
  const label=[chip?.value,preset?.title,d.title,name].join(" ");
  const family=families.find(f=>f===d.family) ??
    (/esp[-_ ]?32[-_ ]?s3/i.test(label) ? "ESP32-S3" : /esp[-_ ]?32/i.test(label) ? "ESP32" :
    /stm32f103c8t6/i.test(label) ? "STM32F103C8T6" : /rp2040/i.test(label) ? "RP2040" :
    /555|timer_(dip|sop)/i.test(label) ? "555 定时" : /电源指示|light_(tht|smd)|^LED[_-]/i.test(label.trim()) ? "电源指示" : "其他");
  const port=usb ? String(usb.value ?? "") : [d.connector,d.usbConnector,d.title,name].join(" ");
  const connector=usb?.supplierId===microUsbId || /micro[-_ ]?usb/i.test(port) ? "Micro-USB" :
    usb?.supplierId==="C165948" || /type[-_ ]?c/i.test(port) ? "Type-C" :
    /直插|_dip|_tht/.test(port) || preset?.assemblyMode==="tht" ? "直插" :
    /贴片|_sop|_smd/.test(port) || preset && /^(timer|light)/.test(preset.id) ? "贴片" : "";
  const title=family==="其他" ? safeName(name || d.title || "未命名板卡") : [family,connector].filter(Boolean).join(" · ");
  const mm=(n:number)=>Math.round(n*.0254*10)/10;
  const size=d.boardMm ?? (d.board && {width:mm(d.board.width),height:mm(d.board.height)});
  const layers=d.board?.layers ?? d.layers;
  const voltage=options.voltage ?? d.voltage ?? preset?.voltage;
  return {title,family,connector,chipId:typeof chipId==="string" && /^C\d+$/.test(chipId) ? chipId : null,
    boardMm:size && [size.width,size.height].every(Number.isFinite) ? {width:size.width,height:size.height} : null,
    layers:Number.isInteger(layers) ? layers : null,voltage:typeof voltage==="number" ? voltage : null,
    createdAt:date.toISOString(),parentDir:options.parentDir};
}

async function checkPath(path:string, directory=true) {
  const stat=await lstat(path);
  if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink!==1) ||
      relative(path,await realpath(path))) throw Error("工程路径无效或含有链接。");
  return stat;
}

export async function validateGeneratedProject(dir:string,file:string,outputRoot?:string) {
  const output=await validateOutputRoot(outputRoot);
  const parent=dirname(dir), parts=relative(output,parent).split(sep);
  if (dir!==resolve(dir) || file!==resolve(file) || dir!==join(parent,"project") || file!==join(parent,"design.json") ||
      !(parts.length===1 && legacy.test(parts[0]!) ||
        parts.length===2 && categories.includes(parts[0]!) && versioned.test(parts[1]!)))
    throw Error("网表比对报告只能写入独立生成目录。");
  if (parts.length===2) await checkPath(dirname(parent));
  await checkPath(parent);
  await checkTree(dir);
  await checkPath(file,false);
  return parent;
}

// 序列化版本分配与目录操作。同一分钟、不同接口的并发构建也占用独立版本。
let queue=Promise.resolve();
function allocate(output:string, meta:ReturnType<typeof describe>, source?:string) {
  const task=queue.then(async()=>{
    const category=join(output,folder(meta.family));
    await checkPath(output);
    await mkdir(category).catch((e:NodeJS.ErrnoException)=>{ if (e.code!=="EEXIST") throw e; });
    await checkPath(category);
    const prefix=meta.family==="其他" ? safeName(meta.title) : folder(meta.family);
    let version=1;
    for (const entry of await readdir(category)) {
      const match=entry.match(versioned);
      if (match && match[1]!.toLowerCase()===prefix.toLowerCase()) version=Math.max(version,Number(match[2])+1);
    }
    if (version>999999999) throw Error("工程版本号已达上限。");
    const date=new Date(meta.createdAt);
    const stamp=new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16).replace(/[-:]/g,"").replace("T","-");
    const dir=join(category,[prefix,"v"+version,meta.connector.replace("-",""),stamp].filter(Boolean).join("_"));
    if (source) {
      await checkPath(source);
      await checkPath(category);
      if (await lstat(dir).catch((e:NodeJS.ErrnoException)=>{ if (e.code!=="ENOENT") throw e; })) throw Error("目标已存在。");
      if (basename(dirname(dirname(source))).startsWith(".cg-review-"))
        await writeFile(join(source,"board-meta.json"),JSON.stringify({...meta,version},null,2));
      await rename(source,dir);
    } else {
      await mkdir(dir);
      await checkPath(dir);
    }
    return {dir,meta:{...meta,version}};
  });
  queue=task.then(()=>{},()=>{});
  return task;
}

export async function createBoardDirectory(outputRoot:string|undefined, design:Design, options?:ArchiveOptions) {
  const output=await validateOutputRoot(outputRoot);
  safeName(design.name ?? "");
  if (output===defaultOutputRoot) await mkdir(output,{recursive:true});
  return allocate(output,describe(design,new Date(),options));
}

// 候选工程先在同卷的临时子目录完成回读与复验，再整体移入版本目录。
export async function publishCandidate(output:string, candidate:{projectDir:string;file:string;meta:Awaited<ReturnType<typeof createBoardDirectory>>["meta"]}) {
  const source=dirname(candidate.projectDir);
  const stage=dirname(dirname(source));
  if (dirname(stage)!==output || !/^\.cg-review-[\w-]{6}$/.test(basename(stage)))
    throw Error("候选工程目录无效。");
  await validateGeneratedProject(candidate.projectDir,candidate.file,stage);
  // 构建工具记录的是临时绝对路径，归档后应能从版本目录直接定位相应文件。
  for(const name of ["build.json","audit.json"]) {
    const path=join(source,name);
    const report=await readObject(path,16*1024*1024);
    await writeFile(path,JSON.stringify(report,(_key,value)=>typeof value==="string" &&
      value.startsWith(source+sep) ? relative(source,value).split(sep).join("/") : value,2));
  }
  const {dir,meta}=await allocate(output,candidate.meta,source);
  return {projectDir:join(dir,"project"),file:join(dir,"design.json"),meta};
}

async function readObject(file:string,limit:number) {
  const stat=await checkPath(file,false);
  if (stat.size>limit) throw Error("工程信息过大。");
  const value=JSON.parse(await readFile(file,"utf8"));
  if (!value || typeof value!=="object" || Array.isArray(value)) throw Error("工程信息无效。");
  return value;
}

async function readEntry(dir:string) {
  const stat=await checkPath(dir);
  const projectDir=join(dir,"project");
  await checkTree(projectDir);
  const indexes=(await readdir(projectDir)).filter(n=>/\.eprj3$/i.test(n));
  if (indexes.length!==1 || (await readObject(join(projectDir,indexes[0]!),1024*1024)).format!=="folder")
    throw Error("缺少有效工程索引。");
  const d:Design=await readObject(join(dir,"board-meta.json"),16384).catch(()=>readObject(join(dir,"design.json"),4*1024*1024));
  if (typeof (d.name ?? d.title)!=="string") throw Error("缺少工程名称。");
  const created=typeof d.createdAt==="string" ? Date.parse(d.createdAt) : NaN;
  const meta=describe(d,Number.isFinite(created)?new Date(created):stat.birthtime);
  const version=Number(basename(dir).match(versioned)?.[2]) || undefined;
  return {...meta,version,projectDir,legacy:!version};
}

export async function scanArchive(input?:unknown) {
  const output=await validateOutputRoot(input);
  const entries:Awaited<ReturnType<typeof readEntry>>[]=[];
  const names=await readdir(output).catch((e:NodeJS.ErrnoException)=>{
    if (output===defaultOutputRoot && e.code==="ENOENT") return [];
    throw e;
  });
  async function add(dir:string) {
    try { entries.push(await readEntry(dir)); }
    catch { /* 跳过链接、损坏或尚未生成完的工程。 */ }
  }
  for (const name of names) {
    const dir=join(output,name);
    if (legacy.test(name)) await add(dir);
    if (!categories.includes(name)) continue;
    try {
      await checkPath(dir);
      for (const child of await readdir(dir)) if (versioned.test(child)) await add(join(dir,child));
    } catch { /* 一个分类不可读不影响其他分类。 */ }
  }
  entries.sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
  const groups=new Map<string,typeof entries>();
  for (const entry of entries) {
    if (!groups.has(entry.family)) groups.set(entry.family,[]);
    groups.get(entry.family)!.push(entry);
  }
  return {groups:Array.from(groups,([family,projects])=>({family,projects}))};
}

async function checkTree(dir:string,depth=0) {
  if (depth>32) throw Error("工程层级过深。");
  await checkPath(dir);
  for (const child of await readdir(dir,{withFileTypes:true})) {
    if (child.isSymbolicLink() || /(?:^|[.])lock$|^~\$/i.test(child.name)) throw Error("工程有链接或被占用。");
    const path=join(dir,child.name);
    if (child.isDirectory()) await checkTree(path,depth+1);
    else await checkPath(path,false);
  }
}

export async function archiveLegacy(input?:unknown,active?:unknown) {
  const output=await validateOutputRoot(input);
  const moved:{from:string;to:string}[]=[], skipped:string[]=[];
  const names=(await readdir(output).catch((e:NodeJS.ErrnoException)=>{
    if (output===defaultOutputRoot && e.code==="ENOENT") return [];
    throw e;
  })).filter(name=>legacy.test(name));
  if (!names.length) return {moved,skipped};
  const sessions=await listSessions();
  const open=sessions.value.filter(s=>s.status!=="closed" && s.path).map(s=>s.path);
  if (typeof active==="string" && active) open.push(active);
  const candidates=[];
  for (const name of names) {
    const source=join(output,name);
    try {
      if (open.some(path=>{
        const offset=relative(source,path);
        return !isAbsolute(offset) && offset!==".." && !offset.startsWith(".."+sep);
      })) { skipped.push(name); continue; }
      candidates.push(await readEntry(source));
    } catch { skipped.push(name); }
  }
  // 旧工程按创建时间从早到晚分配版本，避免随机目录名打乱改版顺序。
  for (const info of candidates.sort((a,b)=>a.createdAt.localeCompare(b.createdAt))) {
    const source=dirname(info.projectDir);
    try {
      await checkTree(source);
      const {dir}=await allocate(output,info,source);
      moved.push({from:info.projectDir,to:join(dir,"project")});
    } catch { skipped.push(basename(source)); }
  }
  return {moved,skipped};
}
