import { stat } from "node:fs/promises";
import { detectCliPath, doctor, readHelp, timeoutHint } from "./lcedaCli.ts";

const commands = ["doctor","session.list","session.close","open","invoke","format.validate","mcp"] as const;
export interface CliCapabilities {
  found: boolean;
  cliPath: string | null;
  connected: boolean;
  bridgeVersion: string | null;
  version: string | null;
  versionMatch: boolean | null;
  commands: Record<typeof commands[number], boolean>;
  status: "ok" | "degraded" | "unavailable" | "timeout";
  hint: string;
}

export function parseCliHelp(help: string) {
  const version = help.match(/\d+\.\d+\.\d+(?:[.+-][\w.-]+)?/)?.[0] ?? null;
  const seen = new Set<string>();
  let group = "", indent = 0;
  for (const line of help.split(/\r?\n/)) {
    const match = /^(\s*)(--mcp|[\w.-]+)(\/)?(?:\s+|$)/.exec(line);
    if (!match) continue;
    const [, spaces, word, slash] = match;
    if (spaces!.length <= indent) group = "";
    if (slash) { group = word!; indent = spaces!.length; continue; }
    if (word === "--mcp") seen.add("mcp");
    else if (word === "session" || word === "format") {
      const sub = line.trim().split(/\s+/)[1];
      if (sub) seen.add(word + "." + sub);
    } else seen.add(group ? group + "." + word : word!);
  }
  const flags = Object.fromEntries(commands.map(c => [c, seen.has(c)])) as CliCapabilities["commands"];
  return {version, commands:flags};
}

async function probe(cliPath: string | null): Promise<CliCapabilities> {
  const result: CliCapabilities = { ...parseCliHelp(""), cliPath, found:!!cliPath,
    connected:false, bridgeVersion:null, versionMatch:null, status:"unavailable",
    hint:"未找到嘉立创 EDA 专业版。请安装桌面客户端或设置 LCEDA_CLI_PATH。" };
  if (!cliPath) return result;
  const [help, health] = await Promise.allSettled([readHelp(cliPath), doctor(cliPath)]);
  if (help.status === "fulfilled") Object.assign(result, parseCliHelp(help.value));
  if (health.status === "rejected") {
    const error = health.reason;
    const timeout = /TIMEOUT|ETIMEDOUT/.test(error?.code);
    result.status = timeout ? "timeout" : "unavailable";
    result.hint = error?.message || "桥接探测失败。";
    if (timeout && !result.hint.includes(timeoutHint)) result.hint += "。" + timeoutHint;
    return result;
  }
  const v = health.value?.value;
  result.connected = v?.connected === true;
  result.bridgeVersion = typeof v?.bridgeVersion === "string" ? v.bridgeVersion : null;
  result.version ??= result.bridgeVersion;
  result.versionMatch = typeof v?.versionMatch === "boolean" ? v.versionMatch : null;
  const missing = commands.filter(c => !result.commands[c]);
  const reasons = [];
  if (!result.connected) reasons.push("桥接未连接");
  if (result.versionMatch === false) reasons.push("CLI 与桥接版本不一致，请检查安装路径");
  if (v?.resultChannel === false) reasons.push("桥接结果通道不可用");
  if (help.status === "rejected") reasons.push("无法读取 CLI 帮助");
  if (missing.length) reasons.push("未识别命令 " + missing.join("、"));
  result.status = help.status === "rejected" && help.reason?.code === "TIMEOUT" ? "timeout" :
    reasons.length ? "degraded" : "ok";
  result.hint = reasons.length ? reasons.join("。") + "。离线功能仍可使用。" : "已连接本机桥接服务。";
  return result;
}

// 安装文件变化立即失效。短期复用成功响应，避免把断线或超时永久缓存。
let cache: {key: string; expires: number; pending: Promise<CliCapabilities>} | undefined;
export async function probeCliCapabilities(cliPath = detectCliPath()) {
  if (!cliPath) return probe(null);
  const file = await stat(cliPath).catch(() => null);
  if (!file) return probe(cliPath);
  const key = JSON.stringify([cliPath, file.size, file.mtimeMs]);
  if (cache?.key === key && Date.now() < cache.expires) return cache.pending;
  const pending = probe(cliPath);
  cache = {key, expires:Date.now() + 30_000, pending};
  const result = await pending;
  if (cache?.pending === pending && result.status !== "ok") cache = undefined;
  return result;
}
