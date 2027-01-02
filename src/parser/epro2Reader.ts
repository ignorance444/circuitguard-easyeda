import { lstat, readFile } from "node:fs/promises";
import { basename, extname, posix } from "node:path";
import { inflateRawSync } from "node:zlib";
import type { ProjectIndex } from "./types.ts";

const MB = 1024 * 1024;
const corrupt = () => new Error(".epro2 ZIP 已损坏或目录信息不一致，请重新导出。");

function checkFlags(flags: number) {
  if (flags & 1) throw new Error("该 .epro2 已加密，请在嘉立创 EDA 中取消密码后重新导出");
  if (flags & ~0x80e) throw new Error(".epro2 含不支持的 ZIP 标志。");
}

function checkPath(name: string) {
  // 同时拒绝 Windows 设备名、备用数据流、尾点及尾空格别名。
  const parts = name.replace(/\/$/, "").split("/");
  if (parts.some(p => !p || /[\\:\x00-\x1f<>"?*|]|[. ]$/.test(p) ||
      /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(p))) {
    throw new Error(".epro2 含不安全路径，禁止路径穿越、绝对路径或设备名。");
  }
}

// Node 20 早期版本没有 zlib.crc32。
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0);
  return n;
});
function crc32(bytes: Buffer) {
  let crc = -1;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255]!;
  return (~crc) >>> 0;
}

export function directory(zip: Buffer, budget = {count:4096, bytes:160*MB}) {
  const u16 = (i: number) => zip.readUInt16LE(i);
  const u32 = (i: number) => zip.readUInt32LE(i);
  let end = zip.length - 22;
  const min = Math.max(0, end - 65535);
  while (end >= min && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== zip.length)) end--;
  if (end < min) throw corrupt();
  const count = u16(end + 10);
  if (u32(end + 4) || u16(end + 8) !== count) throw new Error("不支持分卷 ZIP 工程。");
  if ((budget.count -= count) < 0) throw new Error(".epro2 条目数量超过 4096。");
  const start = u32(end + 16);
  if (start + u32(end + 12) !== end) throw corrupt();
  const entries = [];
  const names = new Set<string>();
  let cursor = start;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || u32(cursor) !== 0x02014b50 || u16(cursor + 34)) throw corrupt();
    const flags = u16(cursor + 8), method = u16(cursor + 10), crc = u32(cursor + 16);
    checkFlags(flags);
    if (method !== 0 && method !== 8) throw new Error("仅支持 STORED 或 DEFLATE 压缩的 .epro2。");
    if ((u16(cursor + 40) & 0xf000) === 0xa000) throw new Error(".epro2 禁止符号链接条目。");
    const compressed = u32(cursor + 20), size = u32(cursor + 24), local = u32(cursor + 42);
    if (size > 96 * MB || (budget.bytes -= size) < 0) throw new Error(".epro2 超出解压上限（单文件 96 MB、总共 256 MB）。");
    if (size > compressed * 200) throw new Error(".epro2 解压膨胀比超过 200 倍，已拒绝读取。");
    const length = u16(cursor + 28);
    const raw = zip.subarray(cursor + 46, cursor + 46 + length);
    cursor += 46 + length + u16(cursor + 30) + u16(cursor + 32);
    if (cursor > end || local + 30 > start || u32(local) !== 0x04034b50) throw corrupt();
    const name = raw.toString("utf8");
    if (name.includes("\ufffd")) throw new Error(".epro2 文件名需要 UTF-8 编码。");
    checkPath(name);
    if (names.has(name.toLowerCase())) throw new Error(".epro2 含重复文件名。");
    names.add(name.toLowerCase());
    checkFlags(u16(local + 6));
    const data = local + 30 + length + u16(local + 28);
    if (flags !== u16(local + 6) || method !== u16(local + 8) || length !== u16(local + 26) ||
        data + compressed > start || !raw.equals(zip.subarray(local + 30, local + 30 + length)) ||
        (!(flags & 8) && (crc !== u32(local + 14) || compressed !== u32(local + 18) || size !== u32(local + 22))) ||
        (method === 0 && compressed !== size)) throw corrupt();
    entries.push({ name, local, end: data + compressed, read() {
      const bytes = zip.subarray(data, data + compressed);
      let result: Buffer;
      try {
        result = method === 0 ? bytes : inflateRawSync(bytes, { maxOutputLength: Math.max(1, size) });
      } catch { throw corrupt(); }
      if (result.length !== size || crc32(result) !== crc) throw corrupt();
      return result;
    } });
  }
  if (cursor !== end) throw corrupt();
  const sorted = [...entries].sort((a,b) => a.local - b.local);
  if (sorted.some((e,i) => i && sorted[i-1]!.end > e.local)) throw corrupt();
  return entries;
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export const oldFormat = "这是旧版 V2 .epro 格式，请在嘉立创 EDA 专业版打开后点 文件 → 另存为(本地) → epro2 (V3格式) 再导入";

export async function readEpro2(path: string) {
  const stat = await lstat(path);
  if (!stat.isFile()) throw new Error("请选择真实的 .epro2 文件，禁止链接。");
  if (stat.size > 192 * MB) throw new Error(".epro2 压缩包超过 192 MB。");
  const v2 = /\.epro$/i.test(path);
  const budget = {count:4096, bytes:256*MB};
  const raw = await readFile(path);
  if (v2 && raw.toString("ascii",0,2)!=="PK") throw new Error(oldFormat);
  let entries = directory(raw,budget);
  let folder = false, pair = false;
  if (/\.zip$/i.test(path)) {
    const projects = entries.filter(e=>/\.(eprj3|epro2)$/i.test(e.name));
    if (projects.length > 1) throw new Error("ZIP 含多个工程，请拆分后导入。");
    const item = projects[0];
    if (!item) pair = true;
    else if (/\.epro2$/i.test(item.name)) {
      entries = directory(item.read(),budget);
      path += "!/"+item.name;
    } else {
      folder = true;
      const prefix = item.name.slice(0,item.name.lastIndexOf("/")+1);
      entries = entries.filter(e=>e.name.startsWith(prefix));
    }
  }
  const indexes = entries.filter(e => folder ? /\.eprj3$/i.test(e.name) :
    /^project2?\.json$/i.test(posix.basename(e.name)));
  if (indexes.length > 1) throw new Error(".epro2 含多个 project.json，无法确认工程。");
  const manifest = indexes[0];
  let meta: unknown = {};
  if (manifest) {
    const data = manifest.read();
    try { meta = JSON.parse(data.toString("utf8").trim()); }
    catch { throw new Error(v2 ? oldFormat : "工程索引 JSON 已损坏。"); }
  }
  if (!object(meta) || (meta.profile !== undefined && !object(meta.profile))) throw new Error(v2 ? oldFormat : ".epro2 工程索引无效。");
  const info = object(meta.project) ? meta.project : {};
  const name = [meta.name, meta.title, meta.projectName,info.name,info.title].find(v => typeof v === "string" && v.trim());
  if (folder && (meta.format !== "folder" || !name)) throw new Error("ZIP 内 .eprj3 索引无效。");
  const index: ProjectIndex = { ...meta, name: typeof name === "string" ? name : basename(path, extname(path)), format: "folder" };

  // 索引只参与匹配，绝不把索引中的路径直接传给文件系统。
  const refs = new Map<string, string>();
  for (const source of [meta, meta.profile]) {
    if (!object(source)) continue;
    for (const key of ["pcbs", "sheets", "schematics", "documents"]) {
      const group = source[key];
      if (!object(group) && !Array.isArray(group)) continue;
      for (const [id, item] of Object.entries(group)) {
        const type = object(item) ? item.docType ?? item.type : undefined;
        const suffix = key !== "documents" ? (key === "pcbs" ? ".epcb2" : ".esch2") :
          type === "PCB" ? ".epcb2" : type === "SCH_PAGE" || type === "SCH" ? ".esch2" : undefined;
        if (!suffix) continue;
        if (!Array.isArray(group)) refs.set(id, suffix);
        const ids = object(item) ? [item.uuid, item.path, item.file, item.fileName] : [item];
        for (const ref of ids) if (typeof ref === "string") refs.set(ref, suffix);
      }
    }
  }
  const files = [];
  const legacyDocuments:string[] = [];
  const targets = new Set<string>();
  for (const entry of entries) {
    if (entry.name.endsWith("/") || entry === manifest) continue;
    const base = posix.basename(entry.name);
    const ext = posix.extname(base).toLowerCase();
    if (v2 && (ext===".epcb" || ext===".esch")) {
      const content = entry.read().toString("utf8").trim();
      if (/^\[\s*"HEAD"|^\{.*"docType"|^\[\s*"DOCTYPE"/i.test(content))
        legacyDocuments.push(base);
      continue;
    }
    const suffix = [".epru", ".epcb2", ".esch2", ".ecfg", ".evar"].includes(ext) ? ext :
      refs.get(entry.name) || refs.get(base);
    if (!suffix) continue;
    const folder = suffix === ".epcb2" || suffix === ".epru" ? "pcb" : "sch";
    const parts = entry.name.split("/");
    const root = parts.findIndex(p => p.toLowerCase() === folder);
    const relative = root < 0 ? base : parts.slice(root + 1).join("/");
    const target = folder + "/" + relative.slice(0, relative.length - ext.length) + suffix;
    if (targets.has(target.toLowerCase())) throw new Error(".epro2 规范化后文档重名。");
    targets.add(target.toLowerCase());
    files.push({ name: entry.name, target, read: entry.read });
  }
  const pcb = files.some(f=>f.target.endsWith(".epcb2") || f.target.endsWith(".epru"));
  const sch = files.some(f=>f.target.endsWith(".esch2") || f.target.endsWith(".epru"));
  if (pair && !(pcb && sch)) throw new Error("ZIP 需要 .eprj3、.epro2 或成对的 .esch2 与 .epcb2。");
  if (!pcb && !sch) {
    if (v2 && !name && !legacyDocuments.length) throw new Error(oldFormat);
    if (!v2) throw new Error(".epro2 未找到 PCB 或原理图文档。");
  }
  if (v2 && legacyDocuments.length) index.legacyDocuments = legacyDocuments;
  return { index, indexPath: path + "!/" + (manifest?.name ?? "project.json"), files };
}
