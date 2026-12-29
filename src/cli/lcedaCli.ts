import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { win32 } from "node:path";

export interface CliResult<T = unknown> {
  ok: true;
  value: T;
  logs?: unknown[];
  durationMs?: number;
}

export class LcedaCliError extends Error {
  constructor(public readonly code: string, message: string, public readonly details?: unknown) {
    super(message);
    this.name = "LcedaCliError";
  }
}

const defaultCli = "D:\\lceda-pro\\lceda-pro.exe";
export const timeoutHint = "嘉立创 EDA 后台可能存在卡死的无窗口残余进程，请在任务管理器结束无窗口的 lceda-pro.exe 后重试";

function timeoutError(args: string[], code = "TIMEOUT") {
  const diagnostic = args[0] === "doctor" || (args[0] === "session" && args[1] === "list");
  return new LcedaCliError(code, "嘉立创 EDA CLI " + (args[0] === "session" ? args.slice(0,2).join(" ") : args[0]) +
    " 执行超时" + (diagnostic ? "。" + timeoutHint : ""));
}

export function detectCliPath(env = process.env, exists = (path: string) => {
  try { return statSync(path).isFile(); } catch { return false; }
}) {
  const roots = [env.ProgramFiles || "C:\\Program Files", env["ProgramFiles(x86)"] || "C:\\Program Files (x86)",
    env.LOCALAPPDATA && win32.join(env.LOCALAPPDATA, "Programs"), env.LOCALAPPDATA, "C:\\"];
  return [env.LCEDA_CLI_PATH?.trim(), defaultCli,
    ...roots.flatMap(root => root ? [win32.join(root, "lceda-pro", "lceda-pro.exe")] : [])
  ].find((path): path is string => !!path && exists(path));
}

export function resolveCliPath(): string {
  const override = process.env.LCEDA_CLI_PATH?.trim();
  // 保留原有通过 PATH 调用自定义命令的用法。
  if (override && !/[\\/]/.test(override)) return override;
  return detectCliPath() ?? (override || defaultCli);
}

function run<T = unknown>(args: string[], timeout = 120_000, executable = resolveCliPath(), signal?: AbortSignal): Promise<CliResult<T>> {
  return new Promise((resolve, reject) => {
    execFile(executable, args, {
      shell: false, windowsHide: true, timeout, signal, maxBuffer: 16 * 1024 * 1024,
    }, (error, stdout, stderr) => {
      if (error?.code === "ENOENT") {
        return reject(new LcedaCliError("ENOENT", `找不到嘉立创 EDA CLI ${executable}，请设置 LCEDA_CLI_PATH`));
      }
      if (error?.killed || error?.code === "ETIMEDOUT") {
        return reject(timeoutError(args));
      }
      let result;
      try {
        result = JSON.parse(stdout.trim());
      } catch {
        // 非零退出时优先报告进程错误，不能将空输出视为成功。
      }
      if (result?.ok === false) {
        if (/TIMEOUT|ETIMEDOUT/.test(result.error?.code)) return reject(timeoutError(args, result.error.code));
        return reject(new LcedaCliError(result.error?.code ?? "CLI_ERROR",
          result.error?.message ?? "嘉立创 EDA CLI 返回失败", result));
      }
      if (error) {
        return reject(new LcedaCliError(String(error.code ?? "EXEC_ERROR"),
          `嘉立创 EDA CLI ${args[0]} 执行失败：${stderr.trim() || error.message}`, result));
      }
      if (result?.ok !== true) {
        return reject(new LcedaCliError("INVALID_JSON", "嘉立创 EDA CLI 未返回有效的 JSON 响应", { stdout, stderr }));
      }
      resolve(result);
    });
  });
}

export function readHelp(path: string) {
  return new Promise<string>((resolve, reject) => {
    execFile(path, ["--help"], {shell:false, windowsHide:true, timeout:15_000}, (error, stdout, stderr) => {
      if (error?.killed || error?.code === "ETIMEDOUT") reject(new LcedaCliError("TIMEOUT", "CLI 帮助探测超时"));
      else if (error) reject(error);
      else resolve(stdout || stderr);
    });
  });
}

export function doctor(executable?: string) {
  return run<{ connected: boolean; [key: string]: unknown }>(["doctor"], 15_000, executable);
}

export function listSessions() {
  return run<{ sessionId: string; origin: string; status: string; headless: boolean; path: string }[]>(
    ["session", "list"], 15_000,
  );
}

export function openBareHeadless() {
  return run<{ sessionId: string; headless?: boolean }>(["open", "--headless", "true"]);
}

export async function formatValidate(filePath: string) {
  const result = await run<{ ok: boolean; summary?: unknown; problems?: unknown[] }>(
    ["format", "validate", "--file", filePath],
  );
  if (result.value?.ok !== true) {
    throw new LcedaCliError("VALIDATION_FAILED", `格式校验未通过：${filePath}`, result);
  }
  return result;
}

export function openProject(projectPath: string, { headless = true } = {}) {
  return run<{ sessionId: string; [key: string]: unknown }>(
    ["open", "--path", projectPath, "--headless", String(headless)],
  );
}

export function invokeCode(sessionId: string, code: string, timeoutMs?: number, signal?: AbortSignal) {
  const args = ["invoke", "--session", sessionId, "--code", code];
  if (timeoutMs === undefined) return run(args, undefined, undefined, signal);
  return run([...args, "--timeout", String(timeoutMs)], timeoutMs + 15_000, undefined, signal);
}

export function closeSession(sessionId: string, { destroy = false } = {}) {
  return run(["session", "close", "--session", sessionId, ...(destroy ? ["--destroy"] : [])]);
}
