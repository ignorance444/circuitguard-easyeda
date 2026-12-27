import { defaultModel, detectCodex } from "../agent/codexBridge.ts";
import { studioChat } from "../agent/studioChat.ts";
import { calcTraceWidth, calcImpedance, calcWidthForImpedance, type TraceWidthParams, type ImpedanceParams, type WidthForImpedanceParams } from "../toolkit/pcbCalculators.ts";
import { runPreflight } from "../sim/electricalPreflight.ts";
import { trackProgress, type ProgressEvent } from "../progress.ts";
import { createServer, type IncomingMessage } from "node:http";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { projectPath, requireCliProject } from "../parser/projectImporter.ts";
export { projectPath };
import { fileURLToPath, pathToFileURL } from "node:url";
import { LcedaCliError } from "../cli/lcedaCli.ts";
import { enrichDoctorStatus, type EdaManager } from "../cli/edaManager.ts";
import { runDrcOnTempCopy, runFormatAudit } from "../cli/drcRunner.ts";
import { renderEda } from "../cli/renderEda.ts";
import { semanticDiff, type Locks } from "../diff/semanticDiff.ts";
import { inspectProject, inspectSchematic } from "../semantic/inspectBoard.ts";
import { parseWish } from "../wish/wishParser.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const assets = new Map([["/", "index.html"], ["/index.html", "index.html"], ["/styles.css", "styles.css"], ["/app.js", "app.js"], ["/markdown.js", "markdown.js"], ["/viewer.js", "viewer.js"], ["/canvas.js", "canvas.js"]]);
const examples = [
  { name: "LaserTimer-555-V1", projectDir: resolve(root, "../LaserTimer-555-V1/project") },
  { name: "V5-Poured", projectDir: resolve(root, "../video-shoot/LaserTimer-555-V5-Poured/project") },
];

function object(data: unknown): Record<string, unknown> {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("请求参数需要 JSON 对象。");
  return data as Record<string, unknown>;
}

async function body(req: IncomingMessage) {
  if (req.headers["content-type"]?.split(";")[0] !== "application/json") throw new Error("请使用 JSON 请求。");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    if ((size += chunk.length) > 65536) throw new Error("请求超过 64 KB。");
    chunks.push(chunk);
  }
  return object(JSON.parse(Buffer.concat(chunks).toString()));
}

function locks(value: unknown): Locks {
  const data = object(value ?? {});
  for (const [key, v] of Object.entries(data)) {
    if (key === "holes" ? typeof v !== "boolean" :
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
  let lastCheck: {dir:string;summary:string} | undefined;
  let checking: Promise<unknown> | undefined;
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
        if (path === "/api/chat/status") {
          const cli = await detectCodex();
          return json({available:!!cli,version:cli?.version,model:defaultModel});
        }
        if (path === "/pcbOrderSchema.js") {
          const js = await readFile(join(root,"dist/config/pcbOrderSchema.js"));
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
          const rows = board.components.map(c => ({
            designator: c.designator ?? "", device: c.deviceName ?? "", footprint: c.footprintName ?? c.footprint ?? "",
            source: board.source, status: "未核验",
          }));
          if (url.searchParams.get("format") === "json") {
            res.setHeader("Content-Disposition", 'attachment; filename="CircuitGuard-BOM.json"');
            return json(rows);
          }
          res.setHeader("Content-Disposition", 'attachment; filename="CircuitGuard-BOM.csv"');
          res.setHeader("Content-Type", "text/csv; charset=utf-8");
          return res.end("\uFEFF位号,器件,封装,来源,状态\r\n" + rows.map(row => Object.values(row)
            .map(cell => csvCell(String(cell))).join(",")).join("\r\n"));
        }
      }
      if (req.method === "POST") {
        const data = await body(req);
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
        if (path === "/api/chat/stream" || path === "/api/project/build-from-wish") {
          const controller = new AbortController();
          res.once("close",()=>controller.abort());
          const start = Date.now();
          const timer = setInterval(()=>send("elapsed",{durationMs:Date.now()-start}),2000);
          try {
            return json(await studioChat(data,path.endsWith("build-from-wish"),controller.signal,progress,lastCheck));
          } finally { clearInterval(timer); }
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
          const board = await inspectProject(await projectPath(data.projectDir), pcbUuid);
          if (!board.pcbCount) throw new Error("原理图或工程摘要没有 PCB 焊盘网表，无法执行电气预检。");
          return json(await runPreflight(board,progress));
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
          if (data.compact===true) return json({...snapshot,traces:snapshot.traces.map(t=>
            [t.layerId,t.startX,t.startY,t.endX,t.endY,t.width,t.netName,t.id])});
          return json(snapshot);
        }
        if (path === "/api/project/format-validate") return json(await runFormatAudit(await requireCliProject(data.projectDir)));
        if (path === "/api/project/render-eda") {
          if (checking) return json({error:"副本任务正在进行，请稍后再试。"},409);
          checking = requireCliProject(data.projectDir).then(dir=>renderEda(dir,pcbUuid,manager));
          try { return json(await checking); }
          finally { checking = undefined; }
        }
        if (path === "/api/project/drc-copy" || path === "/api/project/drc-stream") {
          if (checking) return json({ error: "副本检查正在进行，请稍后再试。" }, 409);
          checking = requireCliProject(data.projectDir).then(async dir => {
            lastCheck = undefined;
            const report = await runDrcOnTempCopy(dir, manager, emit);
            lastCheck = {dir,summary:"上次副本检查 ERC "+
              (report.erc.length && report.erc.every(c=>!c.error) ? report.erc.reduce((n,c)=>n+c.problems!.length,0) : "未完成")+
              "，同步"+(report.sync.ok?"成功":"失败")+"，DRC "+(report.drc.problems?.length ?? "未完成")};
            return report;
          });
          try { return json(await checking); }
          finally { checking = undefined; }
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
  return Object.assign(server, { waitForCheck: () => checking?.catch(() => {}) });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const port = Number(process.env.PORT || 4173);
  createAppServer().listen(port, "127.0.0.1", () => console.log("CircuitGuard Studio  http://127.0.0.1:" + port));
}
