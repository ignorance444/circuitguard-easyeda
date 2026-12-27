import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const cwd = fileURLToPath(new URL("../../vendor/easyeda-eprj3-skill", import.meta.url));
export const defaultModel = process.env.CODEX_MODEL || "gpt-6.3-astra";
export function modelName(value: unknown = defaultModel) {
  if (typeof value !== "string" || !/^[a-z0-9][a-z0-9._-]{0,79}$/i.test(value))
    throw new Error("模型名称无效。");
  return value;
}

export async function detectCodex(signal?:AbortSignal) {
  const run = (exe: string, args: string[]) => {
    signal?.throwIfAborted();
    return promisify(execFile)(exe, args,{ signal, windowsHide: true, timeout: 5000, maxBuffer: 65536, cwd });
  };
  async function probe(path: string) {
    try {
      const version = (await run(path, ["--version"])).stdout.trim();
      if (/^codex-cli \d/.test(version)) return {path, version};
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

export interface ChatOptions {
  model?: string;
  offline?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
  onStage?: (stage:string) => void;
}

// 只通过 stdin 传递需求。即使建板，模型也只提供 JSON，不授予文件写权限。
export async function askCodex(prompt: string, options: ChatOptions = {}) {
  const {signal, onStage, timeoutMs = 60000} = options;
  const model = modelName(options.model);
  const offline = (reason:string) => ({mode:"offline" as const, reason, model});
  if (options.offline) return offline("已选择离线规则模式");
  signal?.throwIfAborted();
  onStage?.("探测本地 Codex");
  const cli = await detectCodex(signal);
  signal?.throwIfAborted();
  if (!cli) return offline("未找到可用的 Codex CLI，请检查安装或 CODEX_CLI_PATH");
  onStage?.("启动 " + model + " · 只读");
  const args = ["exec","--json","--ephemeral","--ignore-user-config","--skip-git-repo-check",
    "--no-read-memories","--no-subagents","--web-search","disabled","--sandbox","read-only",
    "--model",model,"-"];
  return new Promise<{mode:"gpt"; text:string; model:string} | ReturnType<typeof offline>>((resolve,reject)=>{
    const child = spawn(cli.path,args,{cwd,windowsHide:true,stdio:"pipe"});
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
        if (data.type === "turn.started") onStage?.("分析需求与工程上下文");
        if (data.type === "item.started" && data.item?.type === "command_execution") onStage?.("Codex 只读检查");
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
      if (code === 0 && answer) return resolve({mode:"gpt",text:answer,model});
      const reason = /quota|usage.limit|rate.limit|429|credits/i.test(diagnostic) ? "GPT 额度耗尽或请求受限" :
        /login|authenticat|401|sign in|api.key/i.test(diagnostic) ? "请先登录 Codex" :
        /model.*(support|exist|available)/i.test(diagnostic) ? "当前账号无法使用该模型" :
        "Codex 未返回有效回复，请检查登录与网络（退出码 " + code + "）";
      resolve(offline(reason));
    });
    child.stdin.end(prompt);
  });
}
