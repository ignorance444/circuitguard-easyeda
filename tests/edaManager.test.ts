import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { detectCliPath, EdaManager, enrichDoctorStatus } from "../src/cli/edaManager.ts";
import { runDrcOnTempCopy } from "../src/cli/drcRunner.ts";
import * as cli from "../src/cli/lcedaCli.ts";

vi.mock("../src/cli/lcedaCli.ts", async importOriginal => {
  const original = await importOriginal<typeof cli>();
  return { ...original, detectCliPath: vi.fn(original.detectCliPath), doctor: vi.fn(), readHelp: vi.fn(async () => "  doctor\n"),
    openProject: vi.fn(), invokeCode: vi.fn(), closeSession: vi.fn(), listSessions: vi.fn() };
});

let temp: string, file: string, path: string;
beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), "circuitguard-"));
  path = join(temp, "project", "demo.eprj3");
  file = join(temp, "owned-sessions.json");
});
afterEach(async () => {
  vi.resetAllMocks();
  await rm(temp, { recursive: true, force: true });
});

it("按覆盖路径、默认路径、常见安装目录的顺序探测并跳过失效文件", () => {
  const custom = "E:\\eda\\lceda-pro.exe", standard = "D:\\lceda-pro\\lceda-pro.exe";
  const installed = "C:\\Apps\\lceda-pro\\lceda-pro.exe";
  const env = { LCEDA_CLI_PATH: " " + custom + " ", ProgramFiles: "C:\\Apps" };
  expect(detectCliPath(env, () => true)).toBe(custom);
  expect(detectCliPath(env, p => p !== custom)).toBe(standard);
  expect(detectCliPath(env, p => p === installed)).toBe(installed);
  expect(detectCliPath(env, () => false)).toBeUndefined();
});

it("找不到 CLI 时提示如何安装或配置，不伪造版本", async () => {
  vi.mocked(detectCliPath).mockReturnValueOnce(undefined);
  expect(await enrichDoctorStatus()).toMatchObject({ found: false, cliPath: null, connected: false,
    versionMatch: null, bridgeVersion: null, ownedSessionCount: 0, hint: expect.stringMatching(/安装.*LCEDA_CLI_PATH/) });
  expect(cli.doctor).not.toHaveBeenCalled();
});

it("如实报告桥接版本不匹配和探测失败", async () => {
  vi.mocked(detectCliPath).mockReturnValue("cli.exe");
  vi.mocked(cli.doctor).mockResolvedValueOnce({ ok: true, value: {
    connected: true, bridgeVersion: "4.1", versionMatch: false } }).mockRejectedValueOnce(new Error("探测超时"));
  expect(await enrichDoctorStatus(1)).toMatchObject({ found: true, cliPath: "cli.exe", connected: true,
    bridgeVersion: "4.1", versionMatch: false, ownedSessionCount: 1 });
  expect(await enrichDoctorStatus()).toMatchObject({ found: true, connected: false, hint: "探测超时" });
});

function live(id = "mine") {
  return { sessionId: id, status: "alive", path, origin: "cli", headless: true };
}

it("恢复时仅清理登记的自有无头副本，保留用户窗口和其他 CLI 会话", async () => {
  const manager = new EdaManager(file);
  vi.mocked(cli.openProject).mockResolvedValueOnce({ ok: true, value: { sessionId: "mine" } });
  await manager.openHeadless(path);
  expect(cli.openProject).toHaveBeenCalledWith(path, { headless: true });
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual([{ sessionId: "mine", path }]);
  const recovered = new EdaManager(file);
  await recovered.closeOwned("foreign");
  expect(cli.listSessions).not.toHaveBeenCalled();
  vi.mocked(cli.listSessions).mockResolvedValue({ ok: true, value: [
    { ...live("manual"), origin: "user", headless: false }, live("foreign"), live(),
  ] });
  vi.mocked(cli.closeSession).mockResolvedValue({ ok: true, value: true });
  await recovered.cleanup();
  await recovered.cleanup();
  expect(cli.closeSession).toHaveBeenCalledTimes(1);
  expect(cli.closeSession).toHaveBeenCalledWith("mine", { destroy: true });
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual([]);
});

it.each([{ origin: "user" }, { headless: false }, { path: "other.eprj3" }])(
  "即使 ID 相同也不销毁身份不符的会话 %j", async change => {
    await writeFile(file, JSON.stringify([{ sessionId: "mine", path }]));
    vi.mocked(cli.listSessions).mockResolvedValueOnce({ ok: true, value: [{ ...live(), ...change }] });
    await expect(new EdaManager(file).closeOwned("mine")).rejects.toThrow(/不符/);
    expect(cli.closeSession).not.toHaveBeenCalled();
  });

it("关闭失败后保留记录，下次启动可重试，已关闭会话无需再次销毁", async () => {
  await writeFile(file, JSON.stringify([{ sessionId: "mine", path }]));
  vi.mocked(cli.listSessions).mockResolvedValueOnce({ ok: true, value: [live()] })
    .mockResolvedValueOnce({ ok: true, value: [{ ...live(), status: "closed" }] });
  vi.mocked(cli.closeSession).mockRejectedValueOnce(new Error("关闭超时"));
  await expect(new EdaManager(file).closeOwned("mine")).rejects.toThrow("关闭超时");
  expect(JSON.parse(await readFile(file, "utf8"))).toHaveLength(1);
  await new EdaManager(file).cleanup();
  expect(cli.closeSession).toHaveBeenCalledTimes(1);
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual([]);
});

it("拒绝将普通工程纳入无头托管", async () => {
  await expect(new EdaManager(file).openHeadless(join(temp, "original.eprj3"))).rejects.toThrow(/临时副本/);
  expect(cli.openProject).not.toHaveBeenCalled();
});

it("副本整段检查指定额外等待时间，invoke 超时仍销毁自有会话", async () => {
  await writeFile(join(temp, "index.eprj3"), JSON.stringify({ format: "folder", name: "demo" }));
  vi.mocked(cli.openProject).mockImplementationOnce(async index => {
    path = index;
    return { ok: true, value: { sessionId: "mine" } };
  });
  vi.mocked(cli.invokeCode).mockRejectedValueOnce(new Error("invoke timed out"));
  vi.mocked(cli.listSessions).mockImplementation(async () => ({ ok: true, value: [live()] }));
  vi.mocked(cli.closeSession).mockResolvedValue({ ok: true, value: true });
  await expect(runDrcOnTempCopy(temp, new EdaManager(file))).rejects.toThrow("invoke timed out");
  expect(cli.closeSession).toHaveBeenCalledWith("mine", { destroy: true });
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual([]);
  expect(vi.mocked(cli.invokeCode).mock.calls[0]?.[2]).toBe(180_000);
});
