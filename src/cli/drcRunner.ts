import { trackProgress, type ProgressEvent } from "../progress.ts";
import {captureCopper,copperRequested,rebuildCode} from "./copper.ts";
import { readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { archiveOpenError, createProjectCopy, isArchive } from "./projectCopy.ts";
import type { EdaManager } from "./edaManager.ts";
import { closeSession, formatValidate, invokeCode, LcedaCliError, listSessions, openProject } from "./lcedaCli.ts";

function issue(problem: unknown) {
  const p = problem as { severity?: string; level?: string; code?: string };
  const level = String(p?.severity ?? p?.level ?? "").toLowerCase();
  const severity = level.startsWith("warn") ? "warning" : ["error", "fatal"].includes(level)
    ? "error" : level === "info" ? "info" : "unknown";
  return { severity, code: p?.code, detail: problem };
}

export async function runFormatAudit(projectDir: string) {
  if (await isArchive(projectDir)) {
    const copy = await createProjectCopy(projectDir);
    try { return await auditDirectory(copy.dir); }
    finally { await copy.cleanup(); }
  }
  return auditDirectory(projectDir);
}

async function auditDirectory(projectDir: string) {
  const files: { file: string; ok: boolean; durationMs?: number; summary?: unknown; problems: ReturnType<typeof issue>[] | null }[] = [];
  async function visit(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await visit(path);
      if (!entry.isFile() || !/\.(epcb2|esch2)$/i.test(entry.name)) continue;
      let result;
      try {
        result = await formatValidate(path);
      } catch (e) {
        const response = e instanceof LcedaCliError && e.details as Awaited<ReturnType<typeof formatValidate>>;
        if (!response || response.ok !== true || response.value?.ok !== false) throw e;
        result = response;
      }
      const { ok, problems, summary } = result.value;
      files.push({ file: relative(projectDir, path), ok, durationMs: result.durationMs,
        summary, problems: problems?.map(issue) ?? null });
    }
  }
  await visit(projectDir);
  if (!files.length) throw new Error("工程中没有可校验的 PCB 或原理图文件。");
  return { ok: files.every(file => file.ok), files };
}

type Check = { uuid: string; problems?: unknown[]; error?: string };
export type ExpectedBoard = {id:string;pins:Record<string,string>;padCount:number}[];
export interface Report {
  copper?:{layer:number;id:string;regions:number}[];
  erc: Check[];
  sync: { ok: boolean; error?: string };
  drc: Check;
}

// 文档来自当前会话。仅向 invoke 传入固定代码，不插入路径或工程字段。
const editorMethods = ["dmt_EditorControl.openDocument","dmt_EditorControl.waitForDocumentReady",
  "dmt_EditorControl.activateDocument","dmt_SelectControl.getCurrentDocumentInfo"];
const coreMethods = [...editorMethods, "dmt_Pcb.getAllPcbsInfo","dmt_Schematic.getAllSchematicPagesInfo",
  "sch_Drc.check","pcb_Document.importChanges","pcb_Drc.check"];
const features = `
function available(path) {
  const [owner,method] = path.split(".");
  try { return typeof eda[owner]?.[method] === "function"; } catch { return false; }
}
`;
export const apiProbeCode = features + `
return Object.fromEntries(${JSON.stringify(coreMethods)}.map(path => [path, available(path)]));
`;
const helpers = `
${features}
function requireApi(...paths) {
  const missing = paths.filter(path => !available(path));
  if (missing.length) throw new Error("嘉立创 EDA 缺少 API " + missing.join("、"));
}
async function activate(doc) {
  requireApi(...${JSON.stringify(editorMethods)});
  const editor = eda.dmt_EditorControl;
  const tab = await editor.openDocument(doc.uuid);
  if (!tab || !(await editor.waitForDocumentReady(tab))) throw new Error("文档未就绪");
  if (!(await editor.activateDocument(tab))) throw new Error("文档激活失败");
  await verify(doc, tab);
  return tab;
}
async function verify(doc, tab) {
  requireApi("dmt_SelectControl.getCurrentDocumentInfo");
  const current = await eda.dmt_SelectControl.getCurrentDocumentInfo();
  if (current?.uuid !== doc.uuid || current.tabId !== tab) throw new Error("当前文档与目标不符");
}
async function check(doc, run) {
  try {
    const problems = await run();
    if (!Array.isArray(problems)) throw new Error("检查没有返回问题列表");
    return {uuid:doc.uuid, problems};
  } catch (e) { return {uuid:doc.uuid, error:String(e)}; }
}
`;
const readyCode = `
try {
requireApi("dmt_Pcb.getAllPcbsInfo");
let pcbs = null;
for (let i = 0; i < 30; i++) {
  pcbs = await eda.dmt_Pcb.getAllPcbsInfo();
  if (Array.isArray(pcbs) && pcbs.length > 0) break;
  await new Promise(r => setTimeout(r, 1000));
}
if (!Array.isArray(pcbs) || !pcbs.length || !pcbs[0]?.uuid) throw new Error("未找到 PCB，请检查副本的工程索引与文档字段");
if (pcbs.length !== 1) throw new Error("副本含多个 PCB，目前仅支持单 PCB 的网表同步和 DRC");
return pcbs[0].uuid;
} catch (e) { return {error:String(e)}; }
`;
const ercCode = `
const erc = [];
try {
requireApi("dmt_Schematic.getAllSchematicPagesInfo", "sch_Drc.check");
const pages = await eda.dmt_Schematic.getAllSchematicPagesInfo();
if (!Array.isArray(pages)) throw new Error("未返回原理图页列表");
for (const page of pages) {
  if (!page?.uuid) { erc.push({uuid:"",error:"原理图页缺少 UUID"}); continue; }
  erc.push(await check(page, async () => {
    await activate(page);
    return await eda.sch_Drc.check(true, false, true);
  }));
}
} catch (e) { erc.push({uuid:"",error:String(e)}); }
return erc;
`;
const pcbCode = `
requireApi("dmt_Pcb.getAllPcbsInfo");
const pcbs = await eda.dmt_Pcb.getAllPcbsInfo();
if (pcbs?.length !== 1 || !pcbs[0]?.uuid) throw new Error("副本 PCB 数量或标识变化");
const pcb = pcbs[0];
`;
const syncCode = (expected?:ExpectedBoard) => `
try {
  ${pcbCode}
  requireApi("pcb_Document.importChanges");
  await activate(pcb);
  const ok = (await eda.pcb_Document.importChanges(undefined, true)) === true;
  if (!ok) return {ok,error:"网表同步未返回成功"};
  const expected = ${JSON.stringify(expected ?? [])};
  if (!expected.length) return {ok};
  const [components,file] = await Promise.all([
    eda.pcb_PrimitiveComponent.getAll(),
    eda.pcb_ManufactureData.getNetlistFile("pcb","JLCEDA")
  ]);
  const entries = Object.values(JSON.parse(await file.text()).components);
  const readback = [];
  // 同步成功后仅并发读至多四个实例，所有读取结束后方可切换文档或重建铜区。
  for(let i=0;i<expected.length;i+=4) {
    const batch=await Promise.allSettled(expected.slice(i,i+4).map(async ({id,pins,padCount})=>{
      const part = components.find(c=>c.getState_Designator()===id);
      const map = entries.find(c=>c.props.Designator===id)?.pinInfoMap;
      if (!part || !map) throw Error(id+" 同步后未找到器件或网表");
      const pads = await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(part.getState_PrimitiveId());
      if (pads.length!==padCount || Object.keys(map).length!==Object.keys(pins).length ||
          Object.entries(pins).some(([n,net])=>map[n]?.net!==(net==="NC"?"":net)))
        throw Error(id+" 同步后焊盘数或引脚网络不符");
      return {id,padCount,pins:map};
    }));
    for(const item of batch) {
      if(item.status==="rejected") throw item.reason;
      readback.push(item.value);
    }
  }
  return {ok,readback};
} catch (e) { return {ok:false,error:String(e)}; }
`;
const drcCode = `
try {
${pcbCode}
return await check(pcb, async () => {
  requireApi("pcb_Drc.check","dmt_SelectControl.getCurrentDocumentInfo");
  const current = await eda.dmt_SelectControl.getCurrentDocumentInfo();
  if (current?.uuid !== pcb.uuid || !current.tabId) await activate(pcb);
  else await verify(pcb,current.tabId);
  return await eda.pcb_Drc.check(true, true, true);
});
} catch (e) { return {uuid:"",error:String(e)}; }
`;

// 仅在有待回读网表的候选工程中合并 CLI 往返。各检查在同一个副本内依次执行。
// 每段独立作用域使用与分步检查相同的代码，保留文档切换、身份复核及原始报告。
function combinedReview(expected:ExpectedBoard,withCopper:boolean) {
  const run=(code:string)=>`await (async()=>{\n${code}\n})()`;
  const code=`
const ready=${run(readyCode)};
const erc=${run(ercCode)};
if(typeof ready!=="string" || !ready) return {ready,erc};
const sync=${run(syncCode(expected))};
const planes=${withCopper?'sync.ok ? '+run(pcbCode+"await activate(pcb);\n"+rebuildCode)+' : undefined':'undefined'};
const drc=${run(drcCode)};
return {ready,erc,sync,planes,drc};`;
  // 为 Windows 参数转义、程序路径及会话 ID 留出空间。大工程沿用分步流程。
  return (helpers+code).replace(/["\\]/g,"xx").length<28000?code:undefined;
}
type ReviewBatch={ready:string|{error:string};erc:Check[];sync:Report["sync"];planes?:unknown;drc:Check};

type CollectFiles = (invoke:(code:string)=>Promise<unknown>, report:Report)=>Promise<void>;

export async function runDrcOnTempCopy(projectDir: string, manager?: EdaManager,
  onProgress?: (event:ProgressEvent)=>void, expected?:ExpectedBoard, collect?:CollectFiles) {
  const progress = trackProgress(onProgress);
  progress("准备临时副本");
  let copy: Awaited<ReturnType<typeof createProjectCopy>> | undefined;
  let complete = false;
  let summary = "";
  let session: string | undefined;
  const owned = async () => (await listSessions()).value.some(s=>s.sessionId===session &&
    s.origin==="cli" && s.headless===true && s.status!=="closed" &&
    typeof s.path==="string" && copy && relative(copy.index,s.path)==="");
  try {
    copy = await createProjectCopy(projectDir);
    progress("打开无头会话","已复制独立工程");
    try {
      if (manager) session = await manager.openHeadless(copy.index);
      else {
        const {value} = await openProject(copy.index, {headless:true});
        if (value?.headless === false) throw new Error("未获得无头副本会话。");
        session = value?.sessionId;
      }
      if (!session) throw new Error("CLI 没有返回副本会话 ID。");
      if (!await owned()) throw new Error("未确认独立无头副本会话，已停止检查。");
    } catch (error) {
      throw copy.archive ? archiveOpenError(error) : error;
    }
    const invoke = async (code:string) => (await invokeCode(session!, helpers+code,180_000)).value;
    const withCopper=await copperRequested(copy.dir);
    const code=expected?.length?combinedReview(expected,withCopper):undefined;
    progress(code?"检查副本 · ERC、网表回读与 PCB DRC":"等待 PCB 列表就绪","已获取副本会话");
    const batch=code?await invoke(code) as ReviewBatch:undefined;
    if(code && (!batch || typeof batch!=="object"))throw Error("未取得副本检查报告。");
    const ready = batch?batch.ready:await invoke(readyCode) as string | {error:string};
    const uuid = typeof ready === "string" ? ready : "";
    const blocked = typeof ready === "object" && ready?.error || "";
    if (!uuid && !blocked) throw new Error("未确认 PCB 文档。");
    if(!batch)progress("原理图 ERC",blocked || "已找到 PCB "+uuid,!!blocked);
    const erc = batch?batch.erc:await invoke(ercCode) as Check[];
    const valid = (c:Check) => !!c?.error || (!!c?.uuid && Array.isArray(c.problems));
    if (!Array.isArray(erc) || !erc.every(valid)) throw new Error("ERC 报告不完整。");
    const ercIncomplete = !erc.length || erc.some(c=>c.error);
    if(!batch)progress("网表同步",ercIncomplete ? erc.find(c=>c.error)?.error || "未找到原理图页" :
      erc.length+" 页 · "+erc.reduce((n,c)=>n+(c.problems?.length ?? 0),0)+" 条问题",ercIncomplete);
    const sync = blocked ? {ok:false,error:blocked} : batch?batch.sync:await invoke(syncCode(expected)) as Report["sync"];
    if (typeof sync?.ok !== "boolean") throw new Error("网表同步状态未知。");
    const report:Report={erc,sync,drc:{uuid,error:"待检查"}};
    if(sync.ok && withCopper) {
      if(!batch)progress("重建双面 GND 覆铜","网表同步成功");
      const planes=batch?batch.planes:await invoke(pcbCode+"await activate(pcb);\n"+rebuildCode);
      await captureCopper(copy.dir,report,planes);
    }
    if(!batch)progress("PCB DRC",sync.ok ? "同步成功" : sync.error || "同步未完成",!sync.ok);
    const drc: Check = blocked ? {uuid,error:blocked} : batch?batch.drc:await invoke(drcCode) as Check;
    if (!valid(drc) || (!drc.error && drc.uuid!==uuid)) throw new Error("DRC 报告不完整或文档不符。");
    complete = !drc.error;
    summary = drc.error || drc.problems!.length+" 条问题";
    report.drc=drc;
    if(collect) {
      complete=false;
      progress("导出制造文件",summary);
      await collect(code=>invoke(pcbCode+code),report);
      complete=true;
    }
    return report;
  } catch (error) {
    summary = error instanceof LcedaCliError ? error.message : "阶段未完成";
    if (error instanceof LcedaCliError) {
      if (/\boom\b|out of memory/i.test(summary))
        summary = "嘉立创 EDA 内存不足，请释放内存后重试。"+summary;
      else if (/command space not ready/i.test(summary))
        summary = "嘉立创 EDA 无头编辑器未就绪，请稍后重试。"+summary;
      if (summary!==error.message) throw new LcedaCliError(error.code,summary,error.details);
    }
    throw error;
  } finally {
    progress(copy ? "清理临时副本" : null,summary || "阶段未完成",!complete);
    try {
      try {
        if (session) {
          if (manager) await manager.closeOwned(session);
          else if (await owned()) {
            const closed = await closeSession(session, { destroy: true });
            if (expected && (closed.value as {status?:string})?.status!=="closed") throw Error("未确认无头副本已销毁。");
          }
        }
      } finally {
        await copy?.cleanup();
      }
      progress(null,"副本已清理");
    } catch (error) {
      progress(null,"清理未完成",true);
      throw error;
    }
  }
}
