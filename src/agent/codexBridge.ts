import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";

const cwd = fileURLToPath(new URL("../../vendor/easyeda-eprj3-skill", import.meta.url));
export const defaultModel = process.env.CODEX_MODEL || "gpt-6.3-astra";
export function modelName(value: unknown = defaultModel) {
  if (typeof value !== "string" || !/^[a-z0-9][a-z0-9._-]{0,79}$/i.test(value))
    throw new Error("模型名称无效。");
  return value;
}

let cachedCodex: { cli: { path: string; version: string }; expires: number } | undefined;
export async function detectCodex(signal?:AbortSignal) {
  if (cachedCodex && Date.now() < cachedCodex.expires && !process.env.CODEX_CLI_PATH) return cachedCodex.cli;
  const run = (exe: string, args: string[]) => {
    signal?.throwIfAborted();
    return promisify(execFile)(exe, args,{ signal, windowsHide: true, timeout: 12000, maxBuffer: 65536, cwd });
  };
  async function probe(path: string) {
    try {
      const version = (await run(path, ["--version"])).stdout.trim();
      if (/^codex-cli \d/.test(version)) {
        const cli = {path, version};
        if (!process.env.CODEX_CLI_PATH) cachedCodex = { cli, expires: Date.now() + 300_000 };
        return cli;
      }
    } catch { /* 继续探测下一项 */ }
  }
  if (process.env.CODEX_CLI_PATH) {
    const custom = await probe(process.env.CODEX_CLI_PATH);
    if (custom) return custom;
  }
  if (process.platform === "win32") {
    try {
      const dir = (await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
        "(Get-AppxPackage OpenAI.Codex | Select-Object -First 1).InstallLocation"])).stdout.trim();
      const app = dir && await probe(join(dir,"app","resources","codex.exe"));
      if (app) return app;
    } catch { /* PATH */ }
  }
  return probe(process.platform === "win32" ? "codex.exe" : "codex");
}

// 仅检查本地登录状态，不向前端转发 CLI 输出或发起计费请求。
export async function codexStatus() {
  const cli = await detectCodex();
  const status = {version:cli?.version,model:defaultModel};
  if (!cli) return {...status,available:false,reason:"未找到 Codex"};
  try {
    await promisify(execFile)(cli.path,["login","status"],{cwd,windowsHide:true,timeout:12000,maxBuffer:65536});
    return {...status,available:true};
  } catch (error) {
    const e = error as {killed?:boolean;code?:number};
    return {...status,available:false,reason:e.killed ? "探测超时" : e.code===1 ? "请先登录 Codex" : "探测失败"};
  }
}

export type ChatImage = {name:string; mime:string; dataBase64:string};
export type Effort = "low" | "medium" | "high";
export function chatEffort(value:unknown = "high"):Effort {
  if (value==="low" || value==="medium" || value==="high") return value;
  throw Error("推理档位无效。");
}

export function validateImages(images:unknown = []):ChatImage[] {
  if (!Array.isArray(images) || images.length>4) throw Error("最多上传 4 张图片。");
  for (const image of images) {
    const {name,mime,dataBase64:data}=image ?? {};
    if (typeof name!=="string" || name.length>255 || !["image/png","image/jpeg","image/webp"].includes(mime))
      throw Error("图片仅支持 PNG、JPEG 或 WebP。");
    if (typeof data!=="string" || data.length>8*1024*1024) throw Error("单张图片不能超过 6 MB。");
    const bytes=Buffer.from(data,"base64");
    if (bytes.toString("base64")!==data) throw Error("图片 Base64 格式无效。");
    const head=bytes.toString("hex",0,12);
    const valid=mime==="image/png" ? head.startsWith("89504e470d0a1a0a") :
      mime==="image/jpeg" ? head.startsWith("ffd8ff") : /^52494646.{8}57454250$/.test(head);
    if (!valid) throw Error("图片文件头与 MIME 不一致。");
  }
  return images;
}

export interface ChatOptions {
  images?: ChatImage[];
  effort?: Effort;
  model?: string;
  offline?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
  onStart?: (model:string) => void;
}

// 只通过 stdin 传递需求。即使建板，模型也只提供 JSON，不授予文件写权限。
export async function askCodex(prompt: string, options: ChatOptions = {}) {
  const {signal, onStart, timeoutMs = 180000} = options;
  const images=validateImages(options.images);
  const effort=chatEffort(options.effort);
  const model = modelName(options.model);
  const offline = (reason:string) => ({mode:"offline" as const, reason, model});
  if (options.offline) return offline("已选择离线规则模式");
  signal?.throwIfAborted();
  const cli = await detectCodex(signal);
  signal?.throwIfAborted();
  if (!cli) return offline("未找到可用的 Codex CLI，请检查安装或 CODEX_CLI_PATH");
  const dir=images.length ? await mkdtemp(join(tmpdir(),"circuitguard-images-")) : undefined;
  try {
    const args = ["exec","--json","--ephemeral","--ignore-user-config","--skip-git-repo-check",
      "--no-read-memories","--no-subagents","--web-search","disabled","--disable","shell_tool","--disable","unified_exec","--sandbox","read-only","--effort",effort];
    if (dir) for (const [i,image] of images.entries()) {
      signal?.throwIfAborted();
      const path=join(dir,i+"."+image.mime.slice(6));
      await writeFile(path,Buffer.from(image.dataBase64,"base64"),{flag:"wx",mode:0o600});
      args.push("-i",path);
    }
    signal?.throwIfAborted();
    args.push("--model",model,"-");
    return await execute(cli.path,args);
  } finally {
    if (dir) await rm(dir,{recursive:true,force:true,maxRetries:4});
  }

  function execute(path:string,args:string[]) {
    const start=Date.now();
    type Reply={mode:"gpt"; text:string; model:string; effort:Effort; elapsedMs:number; usage?:Record<string,number>};
    let usage:Reply["usage"];
    return new Promise<Reply | ReturnType<typeof offline>>((resolve,reject)=>{
    const child = spawn(path,args,{cwd,windowsHide:true,stdio:"pipe"});
    child.once("spawn",()=>onStart?.(model));
    let pending = "", answer = "", diagnostic = "", limit = false, timeout = false;
    const abort = () => { child.kill(); };
    const timer = setTimeout(()=>{ timeout = true; abort(); },timeoutMs);
    signal?.addEventListener("abort",abort,{once:true});
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort",abort);
    };
    function event(line:string) {
      try {
        const data = JSON.parse(line);
        if (data.usage && typeof data.usage==="object") {
          usage=Object.fromEntries(Object.entries(data.usage).filter(([key,n])=>
            /^[a-z_]*tokens$/.test(key) && typeof n==="number" && Number.isSafeInteger(n) && n>=0)) as Record<string,number>;
        }
        if (data.type === "item.completed" && data.item?.type === "agent_message" && typeof data.item.text === "string")
          answer = data.item.text.trim();
        if (data.type === "error" || data.type === "turn.failed")
          diagnostic = String(data.message ?? data.error?.message ?? "") + diagnostic.slice(-2048);
      } catch { /* 非 JSON 的诊断信息不得作为回复 */ }
    }
    child.stdin.on("error",()=>{}); // 进程提前结束可能引发 EPIPE，由 close 统一报告。
    child.stdout.setEncoding("utf8").on("data",(chunk:string)=>{
      pending += chunk;
      if (pending.length > 2_000_000) { limit = true; abort(); return; }
      const lines = pending.split("\n");
      pending = lines.pop()!;
      for (const line of lines) event(line);
    });
    child.stderr.setEncoding("utf8").on("data",s=>{ diagnostic = (diagnostic+s).slice(-8192); });
    child.once("error",()=>{ cleanup(); resolve(offline("Codex 启动失败")); });
    child.once("close",code=>{
      cleanup();
      if (signal?.aborted) return reject(signal.reason);
      if (pending) event(pending);
      if (timeout) return resolve(offline("本地 GPT 响应超时"));
      if (limit) return resolve(offline("Codex 输出超过上限"));
      if (code === 0 && answer) return resolve({mode:"gpt",text:answer,model,effort,usage,elapsedMs:Date.now()-start});
      const reason = /quota|usage.limit|rate.limit|429|credits/i.test(diagnostic) ? "GPT 额度耗尽或请求受限" :
        /login|authenticat|401|sign in|api.key/i.test(diagnostic) ? "请先登录 Codex" :
        /model.*(support|exist|available)/i.test(diagnostic) ? "当前账号无法使用该模型" :
        /network|connection|request failed|disconnected|dns/i.test(diagnostic) ? "GPT 网络连接失败" :
        "Codex 未返回有效回复，请检查登录与网络（退出码 " + code + "）";
      resolve(offline(reason));
    });
    child.stdin.end(prompt);
    });
  }
}
