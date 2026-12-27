import type { Dirent } from "node:fs";
import { lstat, open, readFile, readdir, realpath } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, parse, relative, resolve } from "node:path";
import { oldFormat, readEpro2 } from "./epro2Reader.ts";
import { parseDocumentFile } from "./recordParser.ts";
import { parseProjectDirectory } from "./projectParser.ts";
import type { ParsedProject } from "./types.ts";

async function rejectDatabase(path: string) {
  const file = await open(path,"r");
  try {
    const {buffer} = await file.read(Buffer.alloc(16),0,16,0);
    if (buffer.toString("ascii").startsWith("SQLite format 3"))
      throw new Error("检测到嘉立创离线 SQLite 数据库工程，请在专业版中打开后另存为 .epro2 或 .eprj3 文件夹再导入");
    throw new Error("无法识别旧工程文件头，请在专业版中另存为 .epro2 或 .eprj3 再导入。");
  } finally { await file.close(); }
}

async function folderIndex(dir: string, entries: Dirent[]) {
  const indexes = entries.filter(e => /\.eprj3$/i.test(e.name));
  if (!indexes.length) return "none";
  if (indexes.length > 1) return "multiple";
  const file = indexes[0]!;
  if (!file.isFile()) return "invalid";
  const raw = await readFile(join(dir, file.name), "utf8");
  try {
    const index = JSON.parse(raw.trim());
    return index?.format === "folder" && typeof index.name === "string" ? "valid" : "invalid";
  } catch { return "invalid"; }
}

export async function projectPath(input: unknown) {
  if (typeof input !== "string" || !isAbsolute(input) || /^[/\\]{2}/.test(input) ||
      /[\x00-\x1f:]/.test(input.slice(parse(input).root.length)) || input.split(/[/\\]/).includes("..") ||
      resolve(input) === parse(resolve(input)).root) throw new Error("请填写本机工程的绝对路径，禁止路径穿越。");
  const path = resolve(input);
  const stat = await lstat(path);
  if (stat.isSymbolicLink() || relative(path, await realpath(path)) !== "") throw new Error("工程不能通过链接访问。");
  if (stat.isFile() && /\.eprj2?$/i.test(path)) await rejectDatabase(path);
  if (stat.isFile() && /\.(epro2?|zip|epcb2|esch2)$/i.test(path)) return path;
  if (!stat.isDirectory() && !(stat.isFile() && /\.eprj3$/i.test(path)))
    throw new Error("请选择 .eprj3、.epro2、.epro、.zip、.epcb2、.esch2 或工程文件夹。");
  const dir = stat.isFile() ? dirname(path) : path;
  if (dir === parse(dir).root) throw new Error("请选择具体的工程文件夹。");
  const entries = await readdir(dir, { withFileTypes: true });
  const index = await folderIndex(dir, entries);
  if (index === "valid") return dir;
  if (index === "multiple") throw new Error("这个文件夹中有多个 .eprj3 文件，请选择只包含一个工程的文件夹。");
  if (index === "invalid" || stat.isFile()) throw new Error("工程索引无效，请选择文件夹格式的 .eprj3 工程。");

  // 只检查下一层的真实目录，不跟随符号链接或目录联接。
  let found: string | undefined;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const child = join(dir, entry.name);
    if (relative(child, await realpath(child)) !== "") continue;
    if (await folderIndex(child, await readdir(child, { withFileTypes: true })) !== "valid") continue;
    if (found) throw new Error("这里有多个工程，请直接选择要打开的 .eprj3 文件。");
    found = child;
  }
  if (!found) throw new Error("在这个文件夹和下一级文件夹中都没找到有效工程，请选择 .eprj3 文件。");
  return found;
}


export async function requireCliProject(input: unknown) {
  const path = await projectPath(input);
  if (!/\.epro2$/i.test(path) && !(await lstat(path)).isDirectory())
    throw new Error("兼容导入仅供只读预览。请先另存为 .epro2 或 .eprj3 再使用官方 CLI。");
  return path;
}

export async function importProject(path: string, pcbOnly = false, treeOnly = false): Promise<ParsedProject> {
  const stat = await lstat(path);
  if (stat.isDirectory()) return parseProjectDirectory(path, pcbOnly);
  if (stat.isFile() && /\.eprj3$/i.test(path)) return parseProjectDirectory(dirname(path), pcbOnly);
  if (!stat.isFile()) throw new Error("请选择真实文件。");
  const ext = extname(path).toLowerCase();
  if (/^\.eprj2?$/.test(ext)) await rejectDatabase(path);
  if (ext === ".epcb2" || ext === ".esch2") {
    if (stat.size > 32*1024*1024) throw new Error("单文档超过 32 MB。");
    const file = parseDocumentFile(await readFile(path,"utf8"),path,500000);
    const pcb = ext === ".epcb2";
    if (!file.documents.some(d=>pcb ? d.docType==="PCB" : ["SCH","SCH_PAGE"].includes(d.docType ?? "")))
      throw new Error("未找到与扩展名匹配的设计文档。");
    return {indexPath:path, index:{name:basename(path,extname(path)),format:"folder"},
      importLabel:pcb ? "PCB 单文档只读" : "原理图单文档只读",
      pcbs:pcb ? [file] : [],schematics:pcb ? [] : [file]};
  }
  if (![".epro2",".epro",".zip"].includes(ext)) throw new Error("不支持此工程格式。");
  const { index, indexPath, files } = await readEpro2(path);
  const project: ParsedProject = { index, indexPath, pcbs: [], schematics: [] };
  if (ext !== ".epro2") project.importLabel = ext === ".epro" ? "V2 兼容只读" : "ZIP 只读";
  let remaining = 1_500_000;
  for (const file of files) {
    const epru = file.target.endsWith(".epru");
    const pcb = file.target.endsWith(".epcb2");
    if (!epru && !pcb && ((pcbOnly && !project.importLabel) || !file.target.endsWith(".esch2"))) continue;
    let raw:string = file.read().toString("utf8");
    // PCB 打开时，独立图页只读取目录记录。预览图页时仍严格解析全文。
    if (treeOnly && file.target.endsWith(".esch2") && files.some(f=>f.target.endsWith(".epcb2")))
      raw=(raw.match(/^.*"type"\s*:\s*"(DOCHEAD|META)".*$/gm) ?? []).join("\n");
    let doc;
    try { doc = parseDocumentFile(raw, path + "!/" + file.name, remaining); }
    catch (error) {
      if (ext===".epro" && error instanceof SyntaxError) throw new Error(oldFormat);
      throw error;
    }
    remaining -= doc.totalRecords;
    if (epru) {
      const hasPcb = doc.documents.some(d => d.docType === "PCB");
      const hasSch = doc.documents.some(d => d.docType === "SCH" || d.docType === "SCH_PAGE");
      if (hasPcb) project.pcbs.push(doc);
      if (hasSch && (!pcbOnly || !hasPcb)) project.schematics.push(doc);
      if (!hasPcb && !hasSch) throw new Error(".epro2 中的 .epru 未找到 PCB 或原理图文档。");
    } else {
      (pcb ? project.pcbs : project.schematics).push(doc);
    }
  }
  return project;
}
