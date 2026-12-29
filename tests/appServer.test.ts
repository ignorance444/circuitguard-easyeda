import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { createAppServer } from "../src/server/appServer.ts";
import * as cli from "../src/cli/lcedaCli.ts";

vi.mock("../src/cli/lcedaCli.ts", async importOriginal => ({
  ...await importOriginal<typeof cli>(),
  detectCliPath: vi.fn(() => "test-cli.exe"),
  readHelp: vi.fn(async () => "  doctor\n"),
  doctor: vi.fn(), formatValidate: vi.fn(), openProject: vi.fn(), invokeCode: vi.fn(), closeSession: vi.fn(), listSessions: vi.fn(),
}));

const server = createAppServer();
let url: string, parentDir: string, projectDir: string;
beforeAll(async () => {
  vi.mocked(cli.listSessions).mockImplementation(async ()=>{
    const open = vi.mocked(cli.openProject).mock;
    const {value} = await open.results.at(-1)!.value;
    return {ok:true,value:[{sessionId:value.sessionId,origin:"cli",headless:true,status:"alive",path:open.lastCall![0]}]};
  });
  parentDir = await mkdtemp(join(tmpdir(),"cg-api-"));
  projectDir = join(parentDir,"project");
  await mkdir(projectDir);
  await mkdir(join(projectDir,"pcb"));
  await writeFile(join(projectDir,"demo.eprj3"),JSON.stringify({format:"folder",name:"Demo"}));
  await writeFile(join(projectDir,"pcb","board.epcb2"),[
    '{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"demo"}|',
    '{"type":"COMPONENT","id":"1"}||{"x":23,"y":45,"attrs":{"Designator":"R1","DeviceName":"=TEST"}}|',
    '{"type":"POLY","id":"2"}||{"layerId":11,"path":["R",0,200,300,200,0,0]}|',
    '{"type":"LINE","id":"3"}||{"layerId":1,"startX":1,"startY":2,"endX":3,"endY":4,"width":1}|',
  ].join("\n"));
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("端口不可用");
  url = "http://127.0.0.1:" + addr.port;
});
afterAll(async () => {
  server.close();
  if (parentDir) await rm(parentDir,{recursive:true,force:true});
});
const post = (path:string,data:unknown) => fetch(url+"/api/"+path,{
  method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data),
});

it("提供静态工作台、示例和需求解析", async () => {
  expect(await (await fetch(url)).text()).toContain("CircuitGuard Studio");
  expect(await (await fetch(url+"/api/presets")).json()).toBeInstanceOf(Array);
  expect(await (await post("wish/parse",{text:"220V 市电"})).json()).toMatchObject({blocked:true});
  const options = {boardMm:{width:19.5,height:210}};
  expect(await (await post("wish/parse",{text:"做一个 LED 板",options})).json()).toMatchObject({spec:options});
  expect(await (await post("wish/parse",{text:"做 5×4 厘米的板",options})).json())
    .toMatchObject({spec:{boardMm:{width:50,height:40}}});
  vi.mocked(cli.doctor).mockResolvedValueOnce({ok:true,value:{connected:false}});
  expect(await (await fetch(url+"/api/cli/doctor")).json()).toMatchObject({
    value:{connected:false,status:"degraded",commands:{doctor:true,invoke:false}},
  });
});

it("返回真实文件几何、Diff 与防公式注入的 BOM", async () => {
  expect(await (await post("project/inspect",{projectDir})).json()).toMatchObject({
    kpi:{componentCount:1}, traces:[{startX:1}], outlines:[["R",0,200,300,200,0,0]],
  });
  expect(await (await post("project/diff",{before:projectDir,after:projectDir})).json()).toMatchObject({blocked:false});
  const csv = await (await fetch(url+"/api/project/export-bom?projectDir="+encodeURIComponent(projectDir))).text();
  expect(csv).toContain("'=TEST");
  expect(csv).toContain("未核验");
  expect(csv).toContain("board.epcb2");
});

it("直接选择 .eprj3 文件时返回所在工程目录", async () => {
  const response = await post("project/inspect",{projectDir:join(projectDir,"demo.eprj3")});
  expect(await response.json()).toMatchObject({projectDir,name:"Demo",kpi:{componentCount:1}});
});

it("父目录只查找一级，忽略无效索引，遇到多个工程时提示选择", async () => {
  const other = join(parentDir,"other"), nested = join(other,"nested","project");
  await mkdir(nested,{recursive:true});
  const valid = JSON.stringify({format:"folder",name:"Other"});
  await writeFile(join(nested,"deep.eprj3"),valid);
  await expect((await post("project/inspect",{projectDir:other})).json()).resolves.toMatchObject({error:expect.stringContaining("没找到")});
  await writeFile(join(other,"other.eprj3"),JSON.stringify({format:"file",name:"Other"}));
  expect(await (await post("project/inspect",{projectDir:parentDir})).json()).toMatchObject({projectDir,name:"Demo"});
  await writeFile(join(other,"other.eprj3"),valid);
  const ambiguous = await post("project/inspect",{projectDir:parentDir});
  expect(ambiguous.status).toBe(400);
  expect(await ambiguous.json()).toMatchObject({error:expect.stringContaining("多个工程")});
});

it("拒绝直接或经父目录、文件路径访问链接工程", async () => {
  const links = join(parentDir,"links"), link = join(links,"linked");
  await mkdir(links);
  await symlink(projectDir,link,"junction");
  for (const path of [links,link,join(link,"demo.eprj3")])
    expect((await post("project/inspect",{projectDir:path})).status).toBe(400);
});

it("拒绝目录穿越、非工程文件和跨源请求", async () => {
  for (const path of ["/package.json","/..%2fpackage.json","/%5C..%5CREADME.md","/src/index.ts"])
    expect((await fetch(url+path)).ok).toBe(false);
  await writeFile(join(projectDir,"wrong.txt"),"{}");
  for (const path of [".","../","//remote/share","\\\\remote\\share",projectDir+"/../",
    projectDir+"/../project/demo.eprj3",join(projectDir,"wrong.txt"),join(projectDir,"missing.eprj3")])
    expect((await post("project/inspect",{projectDir:path})).status).toBe(400);
  expect((await fetch(url+"/api/presets",{headers:{Origin:"https://example.com"}})).status).toBe(403);
});

it("保留内层格式校验失败的分级问题", async () => {
  vi.mocked(cli.formatValidate).mockRejectedValueOnce(new cli.LcedaCliError("VALIDATION_FAILED","格式问题",
    {ok:true,value:{ok:false,problems:[{code:"SCHEMA_REQUIRED",severity:"error"}]}}));
  expect(await (await post("project/format-validate",{projectDir})).json()).toMatchObject({
    ok:false,files:[{ok:false,problems:[{code:"SCHEMA_REQUIRED",severity:"error"}]}],
  });
});

it("自动检查拒绝可见会话，不调用编辑器也不销毁窗口",async()=>{
  vi.mocked(cli.openProject).mockResolvedValueOnce({ok:true,value:{sessionId:"visible"}});
  const visible={sessionId:"visible",headless:false,origin:"user",path:projectDir,status:"alive"};
  vi.mocked(cli.listSessions).mockResolvedValueOnce({ok:true,value:[visible]})
    .mockResolvedValueOnce({ok:true,value:[visible]});
  const response=await post("project/drc-copy",{projectDir,automatic:true});
  expect((await response.json()).error).toContain("未确认独立无头副本会话");
  expect(cli.invokeCode).not.toHaveBeenCalled();
  expect(cli.closeSession).not.toHaveBeenCalled();
});

it("invoke 异常仍销毁会话并删除独立临时副本", async () => {
  let copied = "";
  vi.mocked(cli.openProject).mockImplementationOnce(async (path,options) => {
    copied = path;
    expect(options?.headless).toBe(true);
    expect(path.startsWith(projectDir)).toBe(false);
    expect(existsSync(path)).toBe(true);
    return {ok:true,value:{sessionId:"mine"}};
  });
  vi.mocked(cli.invokeCode).mockRejectedValueOnce(new cli.LcedaCliError("TIMEOUT","超时"));
  expect((await post("project/drc-copy",{projectDir})).status).toBe(502);
  expect(basename(copied)).toBe("demo.eprj3");
  expect(cli.closeSession).toHaveBeenCalledWith("mine",{destroy:true});
  expect(existsSync(dirname(copied))).toBe(false);
  expect(existsSync(join(projectDir,"demo.eprj3"))).toBe(true);
});

async function events(path:string,data:unknown) {
  const response = await post(path+"-stream",data);
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  return (await response.text()).trim().split("\n\n").map(frame=>{
    const [name,line] = frame.split("\n");
    return {event:name!.slice(7),data:JSON.parse(line!.slice(6))};
  });
}

it("工艺规划 SSE 只报告一次结果，保留真实命中、耗时和兼容结果",async()=>{
  const data = {text:"能不能用彩色丝印"};
  const frames = await events("wish/plan",data);
  const done = frames.filter(f=>f.data.status==="done");
  expect(done).toHaveLength(1);
  expect(done[0]!.data.summary).toContain("彩色丝印");
  expect(done.every(f=>Number.isFinite(f.data.durationMs) && f.data.durationMs>=0)).toBe(true);
  expect(frames.at(-1)).toEqual({event:"result",data:await (await post("wish/parse",data)).json()});
  expect((await events("wish/plan",{text:"板",options:{order:{layers:9}}})).at(-1)?.event).toBe("error");
  const csp = (await fetch(url)).headers.get("content-security-policy");
  expect(csp).toContain("img-src 'self' data: blob:");
  expect(csp).not.toContain("unsafe-inline");
});

it("网表预检 JSON / SSE 返回同一工程的真实统计和预检",async()=>{
  const plain = await (await post("project/simulate",{projectDir})).json();
  const frames = await events("project/simulate",{projectDir});
  expect(frames[1]?.data.summary).toContain("1 个器件");
  expect(frames.at(-1)?.data.findings).toEqual(plain.findings);
  expect(typeof plain.simulator.available).toBe("boolean");
  expect((await events("project/simulate",{projectDir:".."})).at(-1)?.event).toBe("error");
});
it("DRC 流分阶段调用并在发送最终结果前清理",async()=>{
  vi.mocked(cli.openProject).mockResolvedValueOnce({ok:true,value:{sessionId:"stream"}});
  const report = {erc:[{uuid:"sch",problems:[]}],sync:{ok:true},drc:{uuid:"pcb",problems:[{message:"test"}]}};
  for (const value of ["pcb",report.erc,report.sync,report.drc])
    vi.mocked(cli.invokeCode).mockResolvedValueOnce({ok:true,value});
  const frames = await events("project/drc",{projectDir});
  expect(frames.filter(f=>f.data.status==="start").map(f=>f.data.step)).toEqual([
    "准备临时副本","打开无头会话","等待 PCB 列表就绪","原理图 ERC","网表同步","PCB DRC","清理临时副本"]);
  expect(frames.at(-4)?.data.summary).toContain("1 条问题");
  expect(frames.at(-1)).toEqual({event:"result",data:report});
  expect(cli.closeSession).toHaveBeenCalledWith("stream",{destroy:true});
});

it("流式检查超时保留已完成步骤并在错误前销毁会话",async()=>{
  vi.mocked(cli.openProject).mockResolvedValueOnce({ok:true,value:{sessionId:"timeout"}});
  vi.mocked(cli.invokeCode).mockResolvedValueOnce({ok:true,value:"pcb"})
    .mockRejectedValueOnce(new cli.LcedaCliError("REQUEST_TIMEOUT","invoke 超时"));
  const frames = await events("project/drc",{projectDir});
  expect(frames.find(f=>f.data.status==="failed")?.data).toMatchObject({step:"原理图 ERC",summary:"invoke 超时"});
  expect(frames.at(-2)?.data).toMatchObject({step:"清理临时副本",status:"done"});
  expect(frames.at(-1)).toEqual({event:"error",data:{error:"invoke 超时"}});
  expect(cli.closeSession).toHaveBeenCalledWith("timeout",{destroy:true});
});
