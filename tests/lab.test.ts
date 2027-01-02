import {afterAll,beforeAll,expect,it} from "vitest";
import {join,resolve} from "node:path";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {get} from "./boardFixtures.ts";
import {mcuStarter} from "../src/toolkit/mcuStarterBuilder.ts";
import {buildProject} from "../src/toolkit/eprj3Toolkit.ts";
import {standardIds} from "../src/toolkit/standardPower.ts";
import {runBoardSimulation,simulateSnapshot} from "../src/sim/boardSimulator.ts";
import {labStarter,verifyLab,labConflict} from "../src/toolkit/labBoards.ts";
import {labs,labAction,isBuildWish} from "../src/wish/wishParser.ts";
import {studioChat} from "../src/agent/studioChat.ts";
import {inspectProject} from "../src/semantic/inspectBoard.ts";
import type {LibraryDevice} from "../src/cli/libraryLookup.ts";
import fixture from "./fixtures/lab-devices.json";
import pull3300 from "./fixtures/pull3300.json";
import {parseLabEdit,parseWish} from "../src/wish/wishParser.ts";
import {reviseLab} from "../src/toolkit/labBoards.ts";
import {boardFacts} from "../src/agent/boardFacts.ts";
import {managedPlanes} from "../src/toolkit/groundPlane.ts";

const lib=fixture as LibraryDevice[];
const board={width:3150,height:1969,layers:2};
let root:string;
beforeAll(async()=>{root=await mkdtemp(resolve(".task-labs-"));});
afterAll(async()=>{if(root)await rm(root,{recursive:true,force:true});});

it("标准板只标出计划空接的 GPIO 和 SBU，标称值和器件名称一致",async()=>{
  const all=standardIds.map(get);
  const r=all.find(d=>d.supplierId==="C23186")!;
  const starter=mcuStarter(get("C3013945"),board,all.map(d=>d===r?{...d,attributes:{Value:"5.1kΩ"}}:d));
  const p=await buildProject(starter,undefined,root);
  const sch=await readFile(join(p.projectDir,"sch","Schematic1","P1.esch2"),"utf8");
  expect(sch.match(/"key":"NO_CONNECT"/g)).toHaveLength(29);
  expect(sch).toContain('"Name":"5.1kΩ"');
},20000);

it("低热耗版从真实 PCB 核对降压器六脚、储能电感、反馈、自举电容和输出电容",async()=>{
  const starter=mcuStarter(get("C3013945"),board,[...standardIds.map(get),...lib],{regulator:"AP63203"});
  const p=await buildProject(starter,undefined,root);
  const b=await inspectProject(p.projectDir);
  expect(b.components.find(c=>c.designator==="U_REG")?.properties.key.supplierId).toBe("C780769");
  const s=await runBoardSimulation(p.projectDir);
  expect(s.checks.find(c=>c.id==="ldo")).toMatchObject({status:"pass",detail:expect.stringMatching(/AP63203.*0.47/)});
  expect(managedPlanes(b)).toBe(true);
  expect(s.checks.find(c=>c.id==="thermal")).toMatchObject({status:"pass",detail:expect.stringContaining("4.06 mm")});
  expect(simulateSnapshot({...b,pours:[]}).checks.find(c=>c.id==="thermal")?.status).toBe("warning");
  expect(simulateSnapshot({...b,vias:[]}).checks.find(c=>c.id==="thermal")?.status).toBe("warning");
  const reg=b.components.find(c=>c.designator==="U_REG")!;
  b.pads.find(p=>p.componentId===reg.id && p.padNumber==="1")!.net="BUCK_SW";
  expect(simulateSnapshot(b).checks.find(c=>c.id==="ldo")).toMatchObject({status:"fail",detail:expect.stringContaining("U_REG.1")});
},20000);

it.each(labs)("$kind 初版、扩展版、物理锁定与冲突拦截",async({kind,start,extend,conflict})=>{
  expect(isBuildWish(start)).toBe(true);
  expect(isBuildWish(extend)).toBe(true);
  expect(labAction("不要"+extend)).toBeUndefined();
  expect(labAction(start+"再加一块屏幕")).toBeUndefined();
  const first=labAction(start)!,second=labAction(extend)!;
  const v1=await buildProject(labStarter(first,lib),undefined,root);
  const a=await inspectProject(v1.projectDir);
  verifyLab(first,a);
  expect(managedPlanes(a)).toBe(true);
  expect(()=>verifyLab(first,{...a,pours:a.pours.slice(1)})).toThrow("自定义铜区");
  const {writeFile}=await import("node:fs/promises");
  await writeFile(join(v1.projectDir,"..","lab-spec.json"),JSON.stringify(first));
  const plan=(text:string)=>studioChat({projectDir:v1.projectDir,text,planOnly:true,mode:"offline"},false,
    new AbortController().signal,()=>{});
  expect(await plan(extend)).toMatchObject({planned:true,answer:expect.stringMatching(/仅规划，未写入工程[\s\S]*位号.*当前.*计划/)});
  if(kind==="i2c")expect(await plan("再加一颗 EEPROM，地址设为 0x52，顺便把两颗上拉电阻换成 3.3kΩ"))
    .toMatchObject({planned:true,answer:expect.stringMatching(/R1 .*4\.7k .*3\.3k[\s\S]*U2 .*0x52/)});
  expect(await plan("帮我铺地铜")).toMatchObject({planned:false,answer:expect.stringMatching(/已有双面 GND/)});
  expect(await plan("这块板有地铜吗？")).toMatchObject({mode:"facts"});
  expect(await plan(conflict)).toMatchObject({planned:false,answer:labConflict(kind,conflict)});
  expect(labConflict(kind,conflict)).toMatch(/锁定|冲突|不足/);
  const v2=await buildProject(labStarter(second,lib,a),undefined,root);
  const b=await inspectProject(v2.projectDir);
  const delta=verifyLab(second,b,a)!;
  expect(delta.components.map(c=>c.key).sort()).toEqual(kind==="gpio"?["LED2","R3"]:
    kind==="i2c"?["C2","U2"]:["C2","R4","SW1","U2"]);
  expect(delta.routing.some(n=>/^(SPI_|LED1_A|GPIO1)/.test(n))).toBe(false);
  expect(b.pads.every(p=>p.net || b.components.find(c=>c.id===p.componentId)?.designator==="J1")).toBe(true);
  const sim=await runBoardSimulation(v2.projectDir);
  expect(sim.status).toBe("pass");
  if(kind==="gpio") expect(sim.checks.find(c=>c.id==="led")?.detail).toMatch(/0.8 mA.*1.1 mA/);
  else expect(sim.checks.find(c=>c.id==="i2c")?.detail).toMatch(/0x50.*398 ns/);
  if(kind==="i2c") {
    const u=b.components.find(c=>c.designator==="U2")!;
    b.pads.find(p=>p.componentId===u.id && p.padNumber==="1")!.net="GND";
    expect(simulateSnapshot(b).checks.find(c=>c.id==="i2c")).toMatchObject({status:"fail",detail:expect.stringContaining("冲突")});
    expect(()=>verifyLab(second,b,a)).toThrow("U2.1");
  }
},30000);

it("自由改版同时支持新地址、阻值和继续改地址。快速回答取自实际焊盘",async()=>{
  const request="再加一颗 EEPROM，地址设为 0x52，顺便把两颗上拉电阻换成 3.3kΩ";
  expect(parseWish(request).blocked).toBe(false);
  expect(parseWish("尺寸0x52mm，EEPROM").blocked).toBe(true);
  const base={kind:"i2c" as const,extended:false};
  const next=reviseLab(base,parseLabEdit(request)!);
  expect(next).toMatchObject({address:82,pull:3300,extended:true});
  const parts=[...lib,pull3300 as LibraryDevice];
  const a=await inspectProject((await buildProject(labStarter(base,parts),undefined,root)).projectDir);
  const b=await inspectProject((await buildProject(labStarter(next,parts,a),undefined,root)).projectDir);
  const diff=verifyLab(next,b,a,base)!;
  expect(diff.components.filter(c=>c.kind==="changed").map(c=>c.key).sort()).toEqual(["R1","R2"]);
  expect(boardFacts("这块板的实际尺寸是多少？板上两颗 EEPROM 地址怎么确定？请简短回答。",b)).toMatch(/59.99[\s\S]*0x52/);
  expect(boardFacts("SDA 和 SCL 上拉多少？",b)).toContain("3.3 kΩ");
  expect(boardFacts("J1 怎么接？",b)).toContain("3 脚 SDA");
  const final=reviseLab(next,parseLabEdit("把U2地址改成0x53")!);
  const c=await inspectProject((await buildProject(labStarter(final,parts,b),undefined,root)).projectDir);
  expect(verifyLab(final,c,b,next)?.components).toHaveLength(0);
  expect(boardFacts("地址是多少？",c)).toContain("0x53");
  expect(()=>reviseLab(next,{address:80})).toThrow("冲突");
},30000);

it("自由改版支持空闲引脚和分别扩展，不把询问、否定或附带任务误作命令",()=>{
  const base={kind:"gpio" as const,extended:false};
  const target=reviseLab(base,parseLabEdit("再加一颗绿色 LED，接到 J1.7，其他器件别动")!);
  expect(target.pin).toBe(7);
  expect(()=>reviseLab(base,parseLabEdit("再加一颗红灯，接J1.3")!)).toThrow("冲突");
  expect(()=>reviseLab(base,parseLabEdit("加一颗绿灯，再加蜂鸣器")!)).toThrow("暂停");
  expect(parseLabEdit("能不能加一颗绿灯？")).toBeUndefined();
  expect(parseLabEdit("不要加绿灯")).toBeUndefined();
  expect(parseLabEdit("不要铺地铜")).toBeUndefined();
  expect(parseLabEdit("要不要铺地铜？")).toBeUndefined();
  expect(parseLabEdit("请给这块板双面铺地铜")).toEqual({ground:true});
  const first=reviseLab({kind:"multi",extended:false},parseLabEdit("先加一个用户按键")!);
  expect(first).toMatchObject({button:true,memory:false});
  expect(reviseLab(first,parseLabEdit("再加一颗 I²C EEPROM")!)).toMatchObject({button:true,memory:true});
});
