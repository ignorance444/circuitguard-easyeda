import { codexStatus, validateImages, chatEffort } from "../agent/codexBridge.ts";
import { studioChat } from "../agent/studioChat.ts";
import { scanArchive, archiveLegacy } from "../toolkit/boardArchive.ts";
import { calcTraceWidth, calcImpedance, calcWidthForImpedance, type TraceWidthParams, type ImpedanceParams, type WidthForImpedanceParams } from "../toolkit/pcbCalculators.ts";
import { runBoardSimulation } from "../sim/boardSimulator.ts";
import { trackProgress, type ProgressEvent } from "../progress.ts";
import { createServer, type IncomingMessage } from "node:http";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { bomRows } from "../toolkit/bom.ts";
import { projectPath, requireCliProject } from "../parser/projectImporter.ts";
export { projectPath };
import { fileURLToPath, pathToFileURL } from "node:url";
import { LcedaCliError } from "../cli/lcedaCli.ts";
import { detectChipQueries, lookupDevicesViaCli } from "../cli/libraryLookup.ts";
import { enrichDoctorStatus, type EdaManager } from "../cli/edaManager.ts";
import { runDrcOnTempCopy, runFormatAudit, type ExpectedBoard } from "../cli/drcRunner.ts";
import { renderEda } from "../cli/renderEda.ts";
import { exportManufacturing } from "../cli/manufacturing.ts";
import { semanticDiff, type Locks } from "../diff/semanticDiff.ts";
import { compareProject } from "../diff/visualDiff.ts";
import { inspectProject, inspectSchematic } from "../semantic/inspectBoard.ts";
import { parseWish } from "../wish/wishParser.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const assets = new Map([["/", "index.html"], ["/index.html", "index.html"], ["/styles.css", "styles.css"], ["/app.js", "app.js"], ["/studioStatus.js","studioStatus.js"], ["/projectChecks.js", "projectChecks.js"], ["/markdown.js", "markdown.js"], ["/viewer.js", "viewer.js"], ["/canvas.js", "canvas.js"]]);
assets.set("/chatHistory.js","chatHistory.js");
assets.set("/revision.js","revision.js");
assets.set("/revision.css","revision.css");
const examples = [
  { name: "LaserTimer-555-V1", projectDir: resolve(root, "../LaserTimer-555-V1/project") },
  { name: "V5-Poured", projectDir: resolve(root, "../video-shoot/LaserTimer-555-V5-Poured/project") },
];

function object(data: unknown): Record<string, unknown> {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("请求参数需要 JSON 对象。");
  return data as Record<string, unknown>;
}

async function body(req: IncomingMessage, chat:boolean) {
  if (req.headers["content-type"]?.split(";")[0] !== "application/json") throw new Error("请使用 JSON 请求。");
  const chunks: Buffer[] = [];
  let size = 0;
  const limit=65536+(chat?32*1024*1024:0);
  for await (const chunk of req) {
    if ((size += chunk.length) > limit) throw new Error("请求超过大小限制。");
    chunks.push(chunk);
  }
  const data=object(JSON.parse(Buffer.concat(chunks).toString()));
  if (chat) {
    const {images,...rest}=data;
    validateImages(images);
    chatEffort(data.effort);
    if (Buffer.byteLength(JSON.stringify(rest))>65536) throw Error("非图片内容超过 64 KB。");
  }
  return data;
}

function locks(value: unknown): Locks {
  const data = object(value ?? {});
  for (const [key, v] of Object.entries(data)) {
    if (key === "holes" || key === "outline" ? typeof v !== "boolean" :
      !["designators", "nets"].includes(key) || !Array.isArray(v) || v.some(item => typeof item !== "string"))
      throw new Error("锁保护参数无效。");
  }
  return data;
}

function csvCell(value: string) {
  const safe = /^\s*[=+\-@]/.test(value) ? "'" + value : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function createAppServer(manager?: EdaManager) {
  const lookups = new Set<ReturnType<typeof lookupDevicesViaCli>>();
  const lookupLibrary:typeof lookupDevicesViaCli = async (queries,options) => {
    const task = lookupDevicesViaCli(queries,options);
    lookups.add(task);
    try { return await task; }
    finally { lookups.delete(task); }
  };
  let lastCheck: {dir:string;summary:string} | undefined;
  let checking: Promise<unknown> | undefined;
  async function checkCopy(input:unknown, emit:(event:ProgressEvent)=>void, signal?:AbortSignal, expected?:ExpectedBoard) {
    // 建板与手动检查、3D 渲染共用副本锁。排队期间取消的生成请求不再打开会话。
    while (checking) await checking.catch(()=>{});
    signal?.throwIfAborted();
    const task = requireCliProject(input).then(async dir => {
      signal?.throwIfAborted();
      lastCheck = undefined;
      const report = await runDrcOnTempCopy(dir, manager, emit,expected);
      if (!signal?.aborted) lastCheck = {dir,summary:"上次副本检查 ERC "+
        (report.erc.length && report.erc.every(c=>!c.error) ? report.erc.reduce((n,c)=>n+c.problems!.length,0) : "未完成")+
        "，同步"+(report.sync.ok?"成功":"失败")+"，DRC "+(report.drc.problems?.length ?? "未完成")};
      return report;
    });
    checking = task;
    try { return await task; }
    finally { checking = undefined; }
  }
  const server = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'self'; img-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'");
    res.setHeader("Cache-Control", "no-store");
    let streaming = false;
    const send = (event:string,data:unknown) => {
      if (streaming && !res.destroyed) res.write("event: "+event+"\ndata: "+JSON.stringify(data)+"\n\n");
    };
    const emit = (event:ProgressEvent) => send("progress",event);
    const progress = trackProgress(emit);
    const json = (data: unknown, status = 200) => {
      if (streaming) {
        if (status >= 400) progress(null,"未完成",true);
        send(status >= 400 ? "error" : "result",data);
        res.end();
        return;
      }
      res.statusCode = status;
      res.end(JSON.stringify(data));
    };
    try {
      const host = req.headers.host;
      if (!host || !/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host) ||
          (req.headers.origin && req.headers.origin !== "http://" + host) || req.headers["sec-fetch-site"] === "cross-site")
        return json({ error: "仅允许本机同源请求。" }, 403);
      const raw = req.url ?? "/";
      if (!raw.startsWith("/") || /\\|%|\.\./.test(raw.split("?")[0]!)) return json({error:"路径无效。"}, 400);
      const url = new URL(raw, "http://" + host);
      const path = url.pathname;
      if (req.method === "GET") {
        if (path === "/assets/pcb-hero-rgba.png") {
          const png = await readFile(join(root,"build","pcb-hero-rgba.png"));
          res.setHeader("Content-Type","image/png");
          return res.end(png);
        }
        if (path === "/api/projects/archive") return json(await scanArchive(url.searchParams.get("outputRoot") ?? undefined));
        if (path === "/api/chat/status") return json(await codexStatus());
        if (path === "/pcbOrderSchema.js" || path === "/config/pcbOrderSchema.js" || path === "/wish/wishParser.js") {
          const js = await readFile(join(root,path === "/wish/wishParser.js" ? "dist/wish/wishParser.js" : "dist/config/pcbOrderSchema.js"));
          res.setHeader("Content-Type","text/javascript; charset=utf-8");
          return res.end(js);
        }
        const asset = assets.get(path);
        if (asset) {
          const data = await readFile(join(root, "public", asset));
          const type = asset.endsWith(".js") ? "text/javascript" : asset.endsWith(".css") ? "text/css" : "text/html";
          res.setHeader("Content-Type", type + "; charset=utf-8");
          return res.end(data);
        }
        if (path === "/api/cli/doctor") return json({ok:true, value:await (manager?.getStatus() ?? enrichDoctorStatus())});
        if (path === "/api/presets") {
          const presets = [];
          for (const preset of examples) {
            try { await projectPath(preset.projectDir); presets.push(preset); } catch { /* 本机未安装该示例 */ }
          }
          return json(presets);
        }
        if (path === "/api/project/export-bom") {
          const board = await inspectProject(await projectPath(url.searchParams.get("projectDir")), url.searchParams.get("pcbUuid") ?? undefined);
          const rows = bomRows(board);
          if (url.searchParams.get("format") === "json") {
            res.setHeader("Content-Disposition", 'attachment; filename="CircuitGuard-BOM.json"');
            return json(rows);
          }
          res.setHeader("Content-Disposition", 'attachment; filename="CircuitGuard-BOM.csv"');
          res.setHeader("Content-Type", "text/csv; charset=utf-8");
          return res.end("\uFEFF位号,器件,封装,标称值,制造商,制造商料号,供应商,供应商料号,数量,来源,状态\r\n" +
            rows.map(row=>Object.values(row).map(cell=>csvCell(String(cell))).join(",")).join("\r\n"));
        }
      }
      if (req.method === "POST") {
        const data = await body(req,path==="/api/chat/stream" || path==="/api/project/build-from-wish");
        if (path === "/api/projects/archive-legacy") {
          if (checking) return json({error:"副本检查正在进行，请稍后再整理。"},409);
          return json(await archiveLegacy(data.outputRoot,data.projectDir));
        }
        if (["/api/chat/stream","/api/project/build-from-wish","/api/wish/plan-stream","/api/project/simulate-stream","/api/project/drc-stream"].includes(path)) {
          streaming = true;
          res.setHeader("Content-Type","text/event-stream; charset=utf-8");
          res.flushHeaders();
        }
        if (path === "/api/toolkit/calc") {
          const params = object(data.params ?? data);
          switch (data.kind ?? data.operation ?? "traceWidth") {
            case "traceWidth": return json(calcTraceWidth(params as unknown as TraceWidthParams));
            case "impedance": return json(calcImpedance(params as unknown as ImpedanceParams));
            case "widthForImpedance": return json(calcWidthForImpedance(params as unknown as WidthForImpedanceParams));
            default: throw new Error("未知计算类型。");
          }
        }
        if (path === "/api/cli/library-lookup") {
          const {queries,text,limit=3} = data;
          if (typeof limit!=="number" || !Number.isInteger(limit) || limit<1 || limit>5)
            throw new Error("每词候选数量须为 1 至 5 的整数。");
          if (text!==undefined && (typeof text!=="string" || !text.trim() || text.length>1000))
            throw new Error("需求文本须为 1 至 1000 个字符。");
          if (queries!==undefined && (!Array.isArray(queries) || !queries.length || queries.length>3 ||
            queries.some(q=>typeof q!=="string" || !q.trim() || q.length>80 || /[\p{Cc}\p{Cf}\p{Extended_Pictographic}]/u.test(q))))
            throw new Error("请提供 1 至 3 个有效检索词，每个不超过 80 个字符。");
          const words = queries ?? detectChipQueries(text ?? "");
          if (!words.length) throw new Error("请提供芯片型号或立创 C 编号。");
          const controller = new AbortController();
          res.once("close",()=>controller.abort());
          return json(await lookupLibrary(words,{limit,signal:controller.signal}));
        }
        if (path === "/api/chat/stream" || path === "/api/project/build-from-wish") {
          const controller = new AbortController();
          res.once("close",()=>controller.abort());
          // 对话只推送当前工作和独立的模型状态，副本内部记录留在最终报告。
          const stage = (step:string|null) => { if (step) send("progress",{step,status:"start"}); };
          return json(await studioChat(data,path.endsWith("build-from-wish"),controller.signal,stage,lastCheck,
            (dir,expected)=>checkCopy(dir,()=>{},controller.signal,expected),state=>send("ai",state),lookupLibrary,
            selection=>send("preview",{selection})));
        }
        if (path === "/api/wish/parse" || path === "/api/wish/plan-stream") {
          if (typeof data.text !== "string") throw new Error("请填写中文需求。");
          const options = object(data.options ?? {});
          if (options.order !== undefined) object(options.order);
          return json(parseWish(data.text,options,progress));
        }
        const pcbUuid = data.pcbUuid;
        if (pcbUuid !== undefined && typeof pcbUuid !== "string") throw new Error("PCB 标识无效。");
        if (path === "/api/project/simulate" || path === "/api/project/simulate-stream") {
          progress("读取工程网表");
          return json(await runBoardSimulation(await projectPath(data.projectDir),pcbUuid,progress));
        }
        if(path==="/api/project/compare")return json(await compareProject(data.after,data.before));
        if(path==="/api/project/part-library"){
          const code=typeof data.code==="string"?data.code.toUpperCase().trim():"";
          if(!/^C\d{4,12}$/.test(code))throw Error("请填写准确的立创 C 编号。");
          const abort=new AbortController();
          res.once("close",()=>abort.abort());
          const result=await lookupLibrary([code],{limit:1,signal:abort.signal});
          const items=result.items.filter(d=>d.supplierId===code);
          const d=items[0];
          if(!d || items.length!==1 || !d.symbol.pins?.length || !d.footprint.pads?.length)
            throw Error(result.reason || "缺少可核验的符号或焊盘，请检查料号和嘉立创连接。");
          return json({code,title:d.manufacturerId || d.displayTitle,footprint:d.footprintTitle,
            value:d.attributes?.Value,pins:d.symbol.pins.map(p=>({num:p.pinNumber,name:p.pinName})),pads:d.padCount});
        }
        if (path === "/api/project/diff") {
          const a = await inspectProject(await projectPath(data.before));
          const b = await inspectProject(await projectPath(data.after));
          return json(semanticDiff(a, b, locks(data.locks)));
        }
        if (path === "/api/project/inspect-sch") {
          if (data.schPageUuid !== undefined && (typeof data.schPageUuid!=="string" || !data.schPageUuid))
            throw new Error("图页标识无效。");
          return json(await inspectSchematic(await projectPath(data.projectDir),data.schPageUuid));
        }
        if (path === "/api/project/inspect") {
          const snapshot=await inspectProject(await projectPath(data.projectDir), pcbUuid);
          // Canvas 直接消费端点；按需省去重复路径字符串与包围盒，兼容旧调用方。
          if (data.compact===true) return json({...snapshot,footprintGeometry:undefined,traces:snapshot.traces.map(t=>
            [t.layerId,t.startX,t.startY,t.endX,t.endY,t.width,t.netName,t.id])});
          return json(snapshot);
        }
        if (path === "/api/project/format-validate") return json(await runFormatAudit(await requireCliProject(data.projectDir)));
        if (path === "/api/project/manufacturing") {
          if (checking) return json({error:"副本任务正在进行，请稍后再试。"},409);
          checking = requireCliProject(data.projectDir).then(dir=>exportManufacturing(dir,pcbUuid,manager));
          try { return json(await checking); }
          finally { checking = undefined; }
        }
        if (path === "/api/project/render-eda") {
          if (checking) return json({error:"副本任务正在进行，请稍后再试。"},409);
          checking = requireCliProject(data.projectDir).then(dir=>renderEda(dir,pcbUuid,manager));
          try { return json(await checking); }
          finally { checking = undefined; }
        }
        if (path === "/api/project/drc-copy" || path === "/api/project/drc-stream") {
          if (checking && data.automatic!==true) return json({ error: "副本检查正在进行，请稍后再试。" }, 409);
          const controller = new AbortController();
          res.once("close",()=>controller.abort());
          return json(await checkCopy(data.projectDir,emit,controller.signal));
        }
      }
      json({ error: "找不到请求的资源。" }, 404);
    } catch (e) {
      const cli = e instanceof LcedaCliError;
      const message = e instanceof Error ? e.message : "";
      json({ error: cli || /[\u4e00-\u9fff]/.test(message) && !("code" in Object(e)) && !(e instanceof SyntaxError)
        ? message : "无法读取请求或工程，请检查路径、权限及文件格式。" }, cli ? 502 : 400);
    }
  });
  // 关闭窗口会断开 HTTP 连接，但后台的检查仍需完成 finally 清理。
  return Object.assign(server, { waitForCheck: () => Promise.allSettled([checking,...lookups]) });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.env.PORT || 4173);
  createAppServer().listen(port, "127.0.0.1", () => console.log("CircuitGuard Studio  http://127.0.0.1:" + port));
}
