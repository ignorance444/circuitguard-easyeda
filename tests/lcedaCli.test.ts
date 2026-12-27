import { execFile } from "node:child_process";
import { afterEach, expect, it, vi } from "vitest";
import {
  closeSession, doctor, formatValidate, invokeCode, openProject, resolveCliPath,
} from "../src/index.ts";

vi.mock("node:child_process", () => ({ execFile: vi.fn() }));

function respond(stdout: string, error: object | null = null, stderr = "") {
  vi.mocked(execFile).mockImplementationOnce((...args: unknown[]) => {
    const callback = args.at(-1) as (error: object | null, stdout: string, stderr: string) => void;
    callback(error, stdout, stderr);
    return {} as ReturnType<typeof execFile>;
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it("使用默认路径或当前环境变量，解析带换行的官方 JSON", async () => {
  vi.stubEnv("LCEDA_CLI_PATH", undefined);
  expect(resolveCliPath()).toBe(String.raw`D:\lceda-pro\lceda-pro.exe`);
  vi.stubEnv("LCEDA_CLI_PATH", "custom cli.exe");
  const response = { ok: true, value: { connected: false }, logs: [], durationMs: 3 };
  respond(JSON.stringify(response) + "\r\n");
  expect(await doctor()).toEqual(response);
  expect(execFile).toHaveBeenCalledWith("custom cli.exe", ["doctor"],
    expect.objectContaining({ shell: false }), expect.any(Function));
});

it("使用独立参数传递路径、会话和代码，支持可见与无头模式", async () => {
  const file = "D:/示例 & test/PCB1.epcb2";
  const project = "a b.eprj3";
  const code = 'return await f("x & y");';
  for (let i = 0; i < 6; i++) respond('{"ok":true,"value":{"ok":true,"sessionId":"s"}}');
  await formatValidate(file);
  await openProject(project, { headless: true });
  await openProject(project, { headless: false });
  await invokeCode("s", code);
  await closeSession("s", { destroy: false });
  await closeSession("s", { destroy: true });
  expect(vi.mocked(execFile).mock.calls.map(call => call[1])).toEqual([
    ["format", "validate", "--file", file],
    ["open", "--path", project, "--headless", "true"],
    ["open", "--path", project, "--headless", "false"],
    ["invoke", "--session", "s", "--code", code],
    ["session", "close", "--session", "s"],
    ["session", "close", "--session", "s", "--destroy"],
  ]);
});

it("明确报告缺失的 CLI、执行错误和超时", async () => {
  respond("", { code: "ENOENT" });
  await expect(doctor()).rejects.toThrow(/LCEDA_CLI_PATH/);
  respond("", { code: 2 }, "access denied");
  await expect(doctor()).rejects.toThrow(/access denied/);
  respond("", { killed: true });
  await expect(doctor()).rejects.toMatchObject({ code: "TIMEOUT" });
});

it.each(["", "bad json", "null", "{}"])("拒绝异常响应 %j", async stdout => {
  respond(stdout);
  await expect(doctor()).rejects.toMatchObject({ code: "INVALID_JSON" });
});

it("非零退出时保留官方错误，并识别内层校验失败", async () => {
  respond('{"ok":false,"error":{"code":"BAD_PATH","message":"无效路径"}}', { code: 1 });
  await expect(openProject("missing")).rejects.toMatchObject({ code: "BAD_PATH", message: "无效路径" });
  respond('{"ok":true,"value":{"ok":false,"problems":["invalid"]}}');
  await expect(formatValidate("bad")).rejects.toMatchObject({
    code: "VALIDATION_FAILED", details: { value: { problems: ["invalid"] } },
  });
});
