import { probeCliCapabilities } from "../dist/cli/cliCompat.js";
import { apiProbeCode } from "../dist/cli/drcRunner.js";
import { closeSession, invokeCode, listSessions, openBareHeadless } from "../dist/cli/lcedaCli.js";

async function check() {
  const result = await probeCliCapabilities();
  console.log(JSON.stringify(result, null, 2));
  if (result.status !== "ok") process.exitCode = 1;
  if (!result.connected || !["session.list","session.close","open","invoke"].every(c => result.commands[c])) {
    throw new Error("无法安全创建和清理独立无头会话，核心 API 未探测。");
  }
  const sessions = async () => (await listSessions()).value;
  const existing = new Set((await sessions()).map(s => s.sessionId));
  const { value } = await openBareHeadless();
  const id = value?.sessionId;
  if (!id || existing.has(id) || value.headless === false) throw new Error("未获得独立无头会话。");
  const owned = async () => (await sessions()).some(s =>
    s.sessionId === id && s.origin === "cli" && s.headless === true && s.status !== "closed");
  try {
    if (!await owned()) throw new Error("无法确认自检会话身份。");
    const { value: api } = await invokeCode(id, apiProbeCode, 30000);
    console.log("核心 API", JSON.stringify(api, null, 2));
    if (!api || !Object.keys(api).length || Object.values(api).some(v => v !== true)) {
      throw new Error("核心 API 缺失或探测结果异常。");
    }
  } finally {
    if (await owned()) await closeSession(id, {destroy:true});
  }
}
check().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
