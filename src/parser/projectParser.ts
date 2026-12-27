import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseDocumentFile } from "./recordParser.ts";
import type { ParsedDocumentFile, ParsedProject, ProjectIndex } from "./types.ts";

function isProjectIndex(value: unknown): value is ProjectIndex {
  return !!value && typeof value === "object" &&
    "name" in value && typeof value.name === "string" &&
    "format" in value && value.format === "folder" &&
    (!("profile" in value) || (value.profile !== null &&
      typeof value.profile === "object" && !Array.isArray(value.profile)));
}

async function readDocuments(dir: string, extension: string): Promise<ParsedDocumentFile[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: ParsedDocumentFile[] = [];
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...await readDocuments(path, extension));
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(extension)) {
      files.push(parseDocumentFile(await readFile(path, "utf8"), path));
    }
  }
  return files;
}

export async function parseProjectDirectory(projectDir: string, pcbOnly = false): Promise<ParsedProject> {
  const entries = await readdir(projectDir, { withFileTypes: true });
  const indexes = entries.filter(entry => entry.isFile() && /\.eprj3$/i.test(entry.name));
  if (indexes.length !== 1 || !indexes[0]) {
    throw new Error(`${projectDir} 需要一个 .eprj3 索引，实际找到 ${indexes.length} 个`);
  }

  const indexPath = join(projectDir, indexes[0].name);
  const index: unknown = JSON.parse((await readFile(indexPath, "utf8")).trim());
  if (!isProjectIndex(index)) throw new SyntaxError(`${indexPath} 不是有效的 folder 工程索引`);

  const hasDir = (name: string) => entries.some(entry => entry.isDirectory() && entry.name === name);
  return {
    indexPath,
    index,
    schematics: !pcbOnly && hasDir("sch") ? await readDocuments(join(projectDir, "sch"), ".esch2") : [],
    pcbs: hasDir("pcb") ? await readDocuments(join(projectDir, "pcb"), ".epcb2") : [],
  };
}

export { importProject as parseProjectSource } from "./projectImporter.ts";
