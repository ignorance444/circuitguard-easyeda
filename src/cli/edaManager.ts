import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, relative, sep } from "node:path";
import { closeSession, detectCliPath, listSessions, openProject } from "./lcedaCli.ts";
import { probeCliCapabilities } from "./cliCompat.ts";

export { detectCliPath };

export async function enrichDoctorStatus(ownedSessionCount = 0) {
  return { ...await probeCliCapabilities(), ownedSessionCount };
}

function isTempIndex(path: unknown): path is string {
  if (typeof path !== "string") return false;
  const parts = relative(tmpdir(), path).split(sep);
  return parts.length === 3 && /^circuitguard-[a-z0-9]{6}$/i.test(parts[0]!) &&
    parts[1] === "project" && /\.eprj3$/i.test(parts[2]!);
}

// 只有新建的 DRC 临时副本能进入登记表。可见窗口永不登记。
export class EdaManager {
  private readonly owned = new Map<string, string>();

  constructor(private readonly stateFile: string) {
    if (!existsSync(stateFile)) return;
    try {
      const data = JSON.parse(readFileSync(stateFile, "utf8"));
      if (Array.isArray(data)) for (const entry of data) {
        if (typeof entry?.sessionId === "string" && entry.sessionId && isTempIndex(entry.path))
          this.owned.set(entry.sessionId, entry.path);
      }
    } catch (error) { console.warn("无法读取自有会话记录，跳过恢复。", error); }
  }

  private save() {
    mkdirSync(dirname(this.stateFile), { recursive: true });
    const entries = Array.from(this.owned, ([sessionId, path]) => ({ sessionId, path }));
    writeFileSync(this.stateFile + ".tmp", JSON.stringify(entries), "utf8");
    renameSync(this.stateFile + ".tmp", this.stateFile);
  }

  getStatus() { return enrichDoctorStatus(this.owned.size); }

  async openHeadless(path: string) {
    if (!isTempIndex(path)) throw new Error("只允许托管独立的 DRC 临时副本。");
    const { value } = await openProject(path, { headless: true });
    const id = value?.sessionId;
    if (!id || value.headless === false) throw new Error("未获得无头副本会话。");
    this.owned.set(id, path);
    try { this.save(); }
    catch (error) {
      await this.closeOwned(id);
      throw error;
    }
    return id;
  }

  async closeOwned(id: string) {
    const path = this.owned.get(id);
    if (!path) return;
    const { value } = await listSessions();
    const session = value.find(s => s.sessionId === id);
    if (session && session.status !== "closed") {
      if (session.origin !== "cli" || session.headless !== true ||
          typeof session.path !== "string" || relative(path, session.path) !== "")
        throw new Error("会话身份与无头副本不符，已跳过关闭。");
      await closeSession(id, { destroy: true });
    }
    this.owned.delete(id);
    this.save();
  }

  async cleanup() {
    for (const id of [...this.owned.keys()]) {
      try { await this.closeOwned(id); }
      catch (error) { console.warn("自有会话未清理，已保留记录。", error); }
    }
  }
}
