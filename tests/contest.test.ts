import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { once } from "node:events";
import { mkdtemp, rm, readFile, readdir } from "node:fs/promises";
import { resolve, dirname, join } from "node:path";
import * as compat from "../src/cli/cliCompat.ts";
import * as checks from "../src/cli/drcRunner.ts";
import { studioChat } from "../src/agent/studioChat.ts";
import { inspectProject } from "../src/semantic/inspectBoard.ts";
import { createAppServer } from "../src/server/appServer.ts";
import { buildProject } from "../src/toolkit/eprj3Toolkit.ts";
import { mcuStarter } from "../src/toolkit/mcuStarterBuilder.ts";
import { standardIds } from "../src/toolkit/standardPower.ts";
import { runBoardSimulation } from "../src/sim/boardSimulator.ts";
import { semanticDiff } from "../src/diff/semanticDiff.ts";
import { parseWish } from "../src/wish/wishParser.ts";
import { resolveLocks } from "../src/toolkit/revisionGuard.ts";
import { get, lookup } from "./boardFixtures.ts";
import { bomRows, estimateBom } from "../src/toolkit/bom.ts";
import { exportManufacturing, validateManufacturing } from "../src/cli/manufacturing.ts";

let root:string, projectDir:string;
const library=vi.fn(lookup);
const starter=()=>mcuStarter(get("C3013945"),{width:3150,height:1969,layers:2},standardIds.map(get));
beforeAll(async()=>{
  root=await mkdtemp(resolve(".contest-"));
  projectDir=(await buildProject(starter(),undefined,root)).projectDir;
  vi.spyOn(compat,"probeCliCapabilities").mockResolvedValue({connected:false,hint:"离线回归"} as compat.CliCapabilities);
  vi.spyOn(checks,"runFormatAudit").mockRejectedValue(Error("离线回归"));
},30000);
afterAll(async()=>{vi.restoreAllMocks();if(root) await rm(root,{recursive:true,force:true});});

const chat=(text:string,options:Record<string,unknown>={},build=false)=>
  studioChat({text,outputRoot:root,projectDir,...options},build,new AbortController().signal,vi.fn(),
    undefined,undefined,undefined,library);
const draft=async(text:string,options:Record<string,unknown>={},build=false)=>{
  const result=await chat(text,options,build);
  if(!("projectDir" in result) || !result.projectDir) throw Error(result.answer);
  return result.projectDir;
};
const files=async()=>(await readdir(root,{recursive:true})).sort();

it("00 · BOM 的 21 行都携带料号、数量与相对来源，不能虚构采购核验",async()=>{
  const server=createAppServer().listen(0,"127.0.0.1");
  try {
    await once(server,"listening");
    const addr=server.address();
    if(!addr || typeof addr==="string") throw Error();
    const url="http://127.0.0.1:"+addr.port+"/api/project/export-bom?projectDir="+encodeURIComponent(projectDir);
    const rows=await (await fetch(url+"&format=json")).json();
    expect(rows).toHaveLength(21);
    for(const row of rows) expect(row).toMatchObject({supplierId:expect.stringMatching(/^C\d+$/),quantity:1,
      source:expect.not.stringMatching(/[\\/:]/),status:expect.stringContaining("待复核")});
    const csv=await (await fetch(url)).text();
    expect(csv).toContain("供应商料号,数量,来源");
    expect(csv).not.toContain(root);
  } finally {server.close();}
});

it("00 · 报价不全不报总价，有完整报价才能对照预算，价格必须有来源",async()=>{
  const rows=bomRows(await inspectProject(projectDir));
  const partial=estimateBom(rows,{budget:1});
  expect(partial).toMatchObject({unpriced:21,total:null,overBudgetBy:null});
  const prices=Object.fromEntries(rows.map(r=>[r.supplierId,{unitPrice:0.1111,source:"单元测试虚拟报价"}]));
  const all=estimateBom(rows,{budget:2,prices});
  expect(all).toMatchObject({unpriced:0,total:2.3331,overBudgetBy:0.3331});
  expect(all.parts.find(p=>p.supplierId==="C14663")?.quantity).toBe(4);
  expect(()=>estimateBom(rows,{prices:{C3013945:{unitPrice:1,source:""}}})).toThrow(/来源/);
});

it("00 · 制造导出拒绝损坏的 ZIP 和缺少官方格式检查的工程",async()=>{
  const before=await inspectProject(projectDir);
  expect(()=>validateManufacturing({gerber:"bad",bom:"",placement:""},before)).toThrow(/ZIP/);
  await expect(exportManufacturing(projectDir)).rejects.toThrow(/离线回归/);
});

it("01 · 扩板只改板框，锁定位置不动、原工程不变，下一轮继续保护 D1 和 J_IO",async()=>{
  const before=await inspectProject(projectDir);
  const next=await draft("锁定 U1 位置，板框改成 90x60 mm");
  const after=await inspectProject(next);
  for(const name of ["build.json","audit.json"])
    expect(await readFile(join(dirname(next),name),"utf8")).not.toContain(".cg-review-");
  expect(after.estimatedBoardMm!.width).toBeCloseTo(90,1);
  expect(after.estimatedBoardMm!.height).toBeCloseTo(60,1);
  expect(semanticDiff(before,after,{designators:["U1"]})).toMatchObject({
    blocked:false,components:[],nets:[],routing:["GND"],outlineChanged:true});
  // 板框变大后地铜跟随板边扩展。既有走线、过孔和引脚仍须逐项保持不变。
  expect(after.pours).toHaveLength(2);
  expect(after.pours.every(p=>p.managed && p.netName==="GND")).toBe(true);
  expect(semanticDiff({...before,pours:[]},{...after,pours:[]}).routing).toEqual([]);
  expect((await inspectProject(projectDir)).estimatedBoardMm).toEqual(before.estimatedBoardMm);
  const locked=await draft("锁定 D1、J_IO",{projectDir:next});
  const policy=JSON.parse(await readFile(join(dirname(locked),"board-spec.json"),"utf8"));
  expect(policy.locks.designators).toEqual(["D1","J_IO","U1"]);
  expect(await chat("去掉 TVS",{projectDir:locked})).toMatchObject({mode:"clarification",answer:expect.stringContaining("D1")});
  const unlocked=await draft("解锁 D1，去掉 TVS",{projectDir:locked});
  const diff=semanticDiff(await inspectProject(locked),await inspectProject(unlocked));
  expect(diff.components.map(c=>c.key)).toEqual(["D1"]);
},30000);

it.each([["02 · 锁定 D1，去掉 TVS","D1"],["03 · 锁定 USB1，把 Type-C 换成 Micro-USB","USB1"],
  ["锁定板框，尺寸改成 90x60 mm","板框"],["锁定 U99，去掉 TVS","U99"],
  ["去掉电源灯，增加蜂鸣器","蜂鸣器"],["增加三个用户按键","两个"]])("%s，查库前拒绝且零写入",async(text,why)=>{
  const before=await files();
  library.mockClear();
  expect(await chat(text.split(" · ").at(-1)!)).toMatchObject({mode:"clarification",answer:expect.stringContaining(why)});
  expect(library).not.toHaveBeenCalled();
  expect(await files()).toEqual(before);
});

it("02 · 只锁 GND 不扩大到其他电源网，否定句不解锁 D1",async()=>{
  const before=await inspectProject(projectDir);
  const text="不要 解锁 D1，锁定网络 GND";
  const locks=resolveLocks(before,{designators:["D1"]},parseWish(text).spec.locks,text);
  expect(locks).toMatchObject({designators:["D1"],nets:["GND"]});
});

it("02 · 官方副本检查开始后异常中断，候选目录和版本不能留下",async()=>{
  const before=await files();
  vi.mocked(compat.probeCliCapabilities).mockResolvedValueOnce({connected:true} as compat.CliCapabilities);
  vi.mocked(checks.runFormatAudit).mockResolvedValueOnce({ok:true,files:[]});
  vi.spyOn(checks,"runDrcOnTempCopy").mockRejectedValueOnce(Error("会话已关闭"));
  expect(await chat("去掉 TVS")).toMatchObject({mode:"clarification",answer:expect.stringMatching(/检查中断.*会话已关闭/)});
  expect(await files()).toEqual(before);
},15000);

it("03 · 解除接口锁才能换口，失败的网络锁候选不能进入归档",async()=>{
  const locked=await draft("锁定 USB1");
  const after=await draft("解锁 USB1，把 Type-C 换成 Micro-USB",{projectDir:locked});
  const diff=semanticDiff(await inspectProject(locked),await inspectProject(after),{designators:["USB1"]});
  expect(diff.components.map(c=>c.key).sort()).toEqual(["R_CC1","R_CC2","USB1"]);
  expect(diff.blocked).toBe(true);
  const before=await files();
  expect(await chat("锁定网络 GND，去掉 TVS")).toMatchObject({mode:"clarification",answer:expect.stringMatching(/锁定冲突.*GND/)});
  expect(await files()).toEqual(before);
},30000);

it("04 · 去掉电源灯和电阻，同时加入用户键及上拉电阻，实查 IO4 与地",async()=>{
  const after=await inspectProject(await draft("去掉电源灯，增加一个用户按键"));
  const refs=after.components.map(c=>c.designator);
  expect(refs).not.toContain("LED_PWR");
  expect(refs).not.toContain("R_PWR");
  expect(after.components.find(c=>c.designator==="R_USER1")?.properties.key.supplierId).toBe("C25804");
  const ends=(net:string)=>after.graph.nets[net]?.map(e=>e.designator);
  expect(ends("IO4")).toEqual(expect.arrayContaining(["U1","SW_USER1","R_USER1","J_IO"]));
  expect(ends("GND")).toContain("SW_USER1");
  expect(ends("+3V3")).toContain("R_USER1");
},15000);

it("05 · 重建无误报，真实几何、料值、料号和走线变动都必须识别",async()=>{
  const before=await inspectProject(projectDir);
  const after=await inspectProject((await buildProject(starter(),undefined,root)).projectDir);
  expect(semanticDiff(before,after,{designators:["U1"]})).toMatchObject({
    blocked:false,components:[],nets:[],routing:[],outlineChanged:false});
  const r=after.components.find(c=>c.designator==="R_PWR")!;
  r.properties.key.value="10R";
  r.properties.key.supplierId="C00000";
  after.footprintGeometry[after.components.find(c=>c.designator==="U1")!.footprint!]="[]";
  const t=after.traces[0]!;
  t.width+=1;
  const d=semanticDiff(before,after,{designators:["U1"],nets:[t.netName]});
  expect(d.components.find(c=>c.key==="R_PWR")?.fields).toEqual(expect.arrayContaining(["value","supplierId"]));
  expect(d.lockViolations).toEqual(expect.arrayContaining(["器件 U1","走线 "+t.netName]));
},15000);

it("06 · 仅规划同时约束聊天和直接生成，均不查库、不落盘",async()=>{
  const before=await files();
  library.mockClear();
  for(const build of [false,true]) expect(await chat("把 Type-C 换成 Micro-USB",{planOnly:true,confirmed:true},build))
    .toMatchObject({mode:"clarification",planned:true,answer:expect.stringContaining("未写入")});
  expect(library).not.toHaveBeenCalled();
  expect(await files()).toEqual(before);
});

it("07 · 推荐卡片和手动确认保留原始尺寸、两个用户键",async()=>{
  const presetIntent="画一块 ESP32-S3 开发板，尺寸 90x60 mm，带两个用户按键。";
  const offer=await chat(presetIntent,{projectDir:undefined});
  expect(offer).toMatchObject({presetIntent,presets:expect.arrayContaining([expect.objectContaining({boardMm:{width:90,height:60}})])});
  const prompt="生成这版：ESP32-S3-WROOM-1U-N16R2 初版";
  const plan=await chat(prompt,{presetIntent,projectDir:undefined,planOnly:true});
  expect(plan).toMatchObject({mode:"clarification",planned:true,presetPrompt:prompt,presetIntent});
  const dir=await draft(prompt,{presetIntent,projectDir:undefined,confirmed:true},true);
  const board=await inspectProject(dir);
  expect(board.estimatedBoardMm!.width).toBeCloseTo(90,1);
  expect(board.estimatedBoardMm!.height).toBeCloseTo(60,1);
  for(const i of [1,2]) expect(board.graph.nets["IO"+(3+i)]?.map(e=>e.designator))
    .toEqual(expect.arrayContaining(["U1","J_IO","SW_USER"+i,"R_USER"+i]));
},15000);

it("08 · RP2040 的 57 个空脚不能通过供电或启动功能检查",async()=>{
  const rp=mcuStarter(get("C2961140"),{width:3150,height:1969,layers:2},standardIds.map(get));
  const board=(await buildProject(rp,undefined,root)).projectDir;
  await expect(exportManufacturing(board)).rejects.toThrow(/预检失败.*不能启动/);
  const s=await runBoardSimulation(board);
  expect(s.status).toBe("fail");
  for(const id of ["power","boot"]) expect(s.checks.find(c=>c.id===id)).toMatchObject({status:"fail",detail:expect.stringContaining("不能启动")});
},15000);
