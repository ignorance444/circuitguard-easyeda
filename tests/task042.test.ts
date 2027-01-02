import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { resolve } from "node:path";
import * as compat from "../src/cli/cliCompat.ts";
import * as checks from "../src/cli/drcRunner.ts";
import { studioChat } from "../src/agent/studioChat.ts";
import { inspectProject } from "../src/semantic/inspectBoard.ts";
import { createAppServer } from "../src/server/appServer.ts";
import { buildProject } from "../src/toolkit/eprj3Toolkit.ts";
import { mcuStarter } from "../src/toolkit/mcuStarterBuilder.ts";
import { standardIds } from "../src/toolkit/standardPower.ts";
import { parsePassiveValue, runBoardSimulation, simulateSnapshot } from "../src/sim/boardSimulator.ts";
import { chatHistory } from "../public/chatHistory.js";
import { get, lookup } from "./boardFixtures.ts";
let root:string, projectDir:string;
beforeAll(async()=>{
  root=await mkdtemp(resolve(".task042-"));
  const starter=mcuStarter(get("C3013945"),{width:3150,height:1969,layers:2},standardIds.map(get));
  projectDir=(await buildProject(starter,undefined,root)).projectDir;
},30000);
afterAll(async()=>{if(root) await rm(root,{recursive:true,force:true});});

it("阻容单位按类型识别，拒绝指令和非有限值",()=>{
  expect(["5.1kΩ","10k","1k","330R","0R"].map(v=>parsePassiveValue(v,"R"))).toEqual([5100,10000,1000,330,0]);
  expect(["100nF","10uF","1µF"].map(v=>parsePassiveValue(v,"C"))).toEqual([1e-7,1e-5,1e-6]);
  for(const invalid of ["1k\n.include x","NaN",Infinity,"10uF"]) expect(parsePassiveValue(invalid,"R")).toBeUndefined();
});

it("ESP32-S3 Type-C 板的真实下拉、LED、四点热耗及 40 点 RC 方程",async()=>{
  const s=await runBoardSimulation(projectDir);
  expect(s.checks).toHaveLength(6);
  expect(s.checks.find(c=>c.id==="cc")).toMatchObject({status:"pass",detail:expect.stringMatching(/CC1.*5\.1 kΩ.*CC2.*5\.1 kΩ/)});
  expect(s.checks.find(c=>c.id==="led")?.detail).toContain("1.3 mA");
  expect(s.checks.find(c=>c.id==="led")?.values?.LED_PWRMa).toBeCloseTo((3.3-2)/1000*1000,12);
  expect(s.checks.find(c=>c.id==="cc")?.values).toEqual({CC1Ohms:5100,CC2Ohms:5100});
  expect(s.checks.find(c=>c.id==="boot")?.detail).toMatch(/EN 3.3 V 上拉.*IO0 3.3 V 上拉/);
  expect(s.status).toBe("warning");
  const thermal=s.waveforms.find(w=>w.kind==="ldo")!;
  expect(thermal.title).toContain("AMS1117-3.3");
  expect(thermal.points.map(p=>[p.currentMa,p.powerW,p.tjC])).toEqual([
    [100,.17,35.2],[300,.51,55.6],[500,.85,76],[800,1.36,106.6]]);
  const rc=s.waveforms.find(w=>w.kind==="rc")!;
  expect(rc.tauMs).toBeCloseTo(1,12);
  expect(rc.riseMs).toBeCloseTo(-Math.log(.3),12);
  expect(rc.points).toHaveLength(40);
  rc.points.forEach(({tMs,v},i)=>{
    expect(v).toBeCloseTo(3.3*(1-Math.exp(-tMs)),12);
    if (i) {
      expect(tMs).toBeGreaterThan(rc.points[i-1]!.tMs);
      expect(v).toBeGreaterThan(rc.points[i-1]!.v);
    }
  });
  expect(s.netlist).toMatch(/^V\d+ \w+ 0 DC 3.3 PULSE/m);
  expect(s.netlist).toMatch(/^R\d+_R_CC1 \w+ 0 5100$/m);
  expect(s.netlist).toMatch(/^C\d+_C_EN 0 \w+ 1e-7$/m);
  expect(s.netlist).toMatch(/^D\d+_LED_PWR \w+ 0 LED2$/m);
  expect(s.netlist.trim()).toMatch(/\.op\n\.tran [\d.e+-]+ [\d.e+-]+\n\.end$/);
  if (s.engine==="builtin-nodal") expect(s.engineLabel).toContain("内置等效仿真（非 SPICE 全模型）");
});

it("注入过流、CC 错值、同一焊盘短路和 SPICE 控制文本",async()=>{
  const b=await inspectProject(projectDir);
  const part=(id:string)=>b.components.find(c=>c.designator===id)!;
  part("R_PWR").properties.key.value="10R";
  part("R_CC1").properties.key.value="10k";
  part("R_EN").designator="R_EN\n.control\nshell unsafe";
  const pad=b.pads.find(p=>p.net==="+5V")!;
  b.pads.push({...pad,net:"GND"});
  const s=simulateSnapshot(b);
  expect(s.checks.find(c=>c.id==="led")).toMatchObject({status:"fail",detail:expect.stringContaining("过流")});
  expect(s.checks.find(c=>c.id==="cc")?.status).toBe("warning");
  expect(s.checks.find(c=>c.id==="power")?.status).toBe("fail");
  expect(s.status).toBe("fail");
  expect(s.netlist).not.toMatch(/\.control|^shell|\.include/im);
});

it("仿真接口读取实际工程并拒绝相对路径、穿越和非法 PCB",async()=>{
  const server=createAppServer().listen(0,"127.0.0.1");
  try {
    await once(server,"listening");
    const addr=server.address();
    if (!addr || typeof addr==="string") throw Error();
    const post=(data:unknown)=>fetch("http://127.0.0.1:"+addr.port+"/api/project/simulate",{
      method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(data)});
    const r=await post({projectDir});
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({checks:expect.any(Array),waveforms:expect.arrayContaining([
      expect.objectContaining({kind:"rc"})]),netlist:expect.stringContaining(".tran"),findings:expect.any(Array)});
    for (const bad of [{projectDir:"."},{projectDir:projectDir+"/../project"},{projectDir,pcbUuid:3}])
      expect((await post(bad)).status).toBe(400);
  } finally {server.close();}
});

it.each([["生成这版：STM32F103C8T6 初版",false],["换成 Micro-USB",true]] as const)(
  "%s 真实成板串联检查，官方离线不计通过，历史只保存摘要",async(text,modify)=>{
    vi.spyOn(compat,"probeCliCapabilities").mockResolvedValue({connected:false,hint:"离线回归"} as compat.CliCapabilities);
    vi.spyOn(checks,"runFormatAudit").mockRejectedValue(Error("离线回归"));
    try {
      const progress=vi.fn();
      const r=await studioChat({text,projectDir:modify?projectDir:undefined,outputRoot:root},false,
        new AbortController().signal,progress,undefined,undefined,undefined,lookup);
      if (!("postBuildChecks" in r)) throw Error(r.answer);
      expect(progress.mock.calls.map(c=>c[0]).filter(v=>/^[12]\/2 /.test(v))).toEqual([
        "1/2 正在执行 DRC 检查","2/2 正在执行模拟仿真排查"]);
      expect(r.answer).toMatch(/1\. DRC：官方未完成.*2\. 模拟仿真/);
      expect(r).toHaveProperty("qualityReview");
      expect(r.postBuildChecks.drc).toMatchObject({local:{errors:0},official:{complete:false}});
      const s=r.postBuildChecks.simulation;
      if (!("waveforms" in s)) throw Error(s.error);
      const cc=s.checks.find(c=>c.id==="cc")!;
      if (modify) {
        expect(cc).toMatchObject({status:"skip",detail:expect.stringContaining("Micro-USB")});
        expect(s.netlist).not.toContain("R_CC1");
      } else {
        expect(cc.status).toBe("pass");
        expect(s.checks.find(c=>c.id==="boot")?.detail).toMatch(/NRST 3.3 V.*BOOT0 0 V/);
        expect(s.checks.find(c=>c.id==="led")?.detail).toMatch(/LED_PC13.*1\.3 mA/);
        expect(s.waveforms.find(w=>w.kind==="rc")?.title).toContain("NRST");
      }
      const h=chatHistory([]);
      h.append(r.answer,false,true,r);
      expect(JSON.stringify(h.entries)).not.toMatch(/netlist|waveforms|\.tran /);
      expect(h.entries[0].messages[0].text).toContain(s.summary);
    } finally {vi.restoreAllMocks();}
  },60000);
