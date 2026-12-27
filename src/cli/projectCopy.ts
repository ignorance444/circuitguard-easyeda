import { cp, lstat, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { readEpro2 } from "../parser/epro2Reader.ts";
import { parseProjectDirectory } from "../parser/projectParser.ts";
import { LcedaCliError } from "./lcedaCli.ts";

export async function isArchive(path: string) {
  return /\.epro2$/i.test(path) && (await lstat(path)).isFile();
}

export async function createProjectCopy(path: string) {
  const archive = await isArchive(path);
  const temp = await mkdtemp(join(tmpdir(), "circuitguard-"));
  const dir = join(temp, "project");
  const cleanup = () => rm(temp, { recursive: true, force: true, maxRetries: 4 });
  try {
    if (archive) {
      const { index, files } = await readEpro2(path);
      await mkdir(dir);
      for (const file of files) {
        const target = join(dir, file.target);
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, file.read(), { flag: "wx" });
      }
      const indexPath = join(dir, "project.eprj3");
      await writeFile(indexPath, JSON.stringify(index), { flag: "wx" });
      return { dir, index: indexPath, cleanup, archive };
    }
    const source = resolve(path);
    if (temp.startsWith(source + sep)) throw new Error("工程目录不能包含系统临时目录。");
    await cp(source, dir, { recursive: true, filter: async file => {
      if ((await lstat(file)).isSymbolicLink()) throw new Error("副本不允许包含符号链接。");
      return true;
    } });
    const { indexPath } = await parseProjectDirectory(dir);
    return { dir, index: indexPath, cleanup, archive };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

export function archiveOpenError(error: unknown) {
  const reason = error instanceof Error ? error.message : String(error);
  return new LcedaCliError("ARCHIVE_OPEN_FAILED",
    "嘉立创 EDA 未能打开 .epro2 副本，可能缺少工程字段。请尝试导出 .eprj3 文件夹工程。原因为 " + reason, error);
}
