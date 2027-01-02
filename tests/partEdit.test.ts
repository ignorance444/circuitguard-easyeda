import {afterAll,beforeAll,expect,it} from "vitest";
import {mkdtemp,rm,writeFile,readFile} from "node:fs/promises";
import {dirname,join,resolve} from "node:path";
import {buildProject,runLocalDrc,runNetlistAudit} from "../src/toolkit/eprj3Toolkit.ts";
import {labStarter} from "../src/toolkit/labBoards.ts";
import {mcuStarter} from "../src/toolkit/mcuStarterBuilder.ts";
import {standardIds} from "../src/toolkit/standardPower.ts";
import {parsePartEdit,parseWish,parseSensorWish} from "../src/wish/wishParser.ts";
import {inspectSensors,planSensor} from "../src/toolkit/sensor.ts";
import {simulateSnapshot} from "../src/sim/boardSimulator.ts";
import {boardFacts} from "../src/agent/boardFacts.ts";
import sensorFixture from "./fixtures/sensor-devices.json";
import {planParts,prepareParts,checkParts} from "../src/toolkit/partEdit.ts";
import {compareProject,visualDiff} from "../src/diff/visualDiff.ts";
import {studioChat} from "../src/agent/studioChat.ts";
import {inspectProject} from "../src/semantic/inspectBoard.ts";
import {get} from "./boardFixtures.ts";
import type {LibraryDevice,lookupDevicesViaCli} from "../src/cli/libraryLookup.ts";
import fixture from "./fixtures/lab-devices.json";

const lib=fixture as LibraryDevice[];
const lookup:typeof lookupDevicesViaCli=async ids=>({status:"ok",items:ids.map(id=>lib.find(d=>d.supplierId===id)??get(id)),queriedAt:"fixture"});
const command="新增 J4 C718241，1=+3V3，2=GND，3=SDA，4=SCL";
let root:string,dir:string;

async function create(kind:"gpio"|"i2c"){
  const spec={kind,extended:false};
  const {projectDir}=await buildProject(labStarter(spec,lib),undefined,root);
  await writeFile(join(dirname(projectDir),"lab-spec.json"),JSON.stringify(spec));
  return projectDir;
}
beforeAll(async()=>{root=await mkdtemp(resolve(".task-edit-"));dir=await create("i2c");},20000);
afterAll(async()=>{if(root)await rm(root,{recursive:true,force:true});});
const edits=(s:string)=>parsePartEdit(s)!.edits;
const signal=()=>new AbortController().signal;
const request="帮我增加一个温湿度传感器";
const sensors=sensorFixture as unknown as LibraryDevice[];
const sensorLookup:typeof lookupDevicesViaCli=async ids=>({status:"ok",items:ids.map(id=>[...sensors,...lib].find(d=>d.supplierId===id)!),queriedAt:"fixture"});

it("自然语言只接受单一安装命令，不截取数量、否定、提问或其他器件",()=>{
  for(const s of [request,"请帮我在这块板上装一颗温湿度传感器","加个温湿度传感器并自动布线","新增一个 I²C 温湿度传感器"])
    expect(parseSensorWish(s)).toEqual({another:false});
  expect(parseSensorWish("再加一颗 hdc1080")).toEqual({another:true,model:"HDC1080"});
  for(const s of ["可以加个温湿度传感器吗","别增加温湿度传感器","加2个温湿度传感器","加一个温湿度传感器，删除 J1",
    "加温湿度传感器但先别改板","增加 SHT40 温湿度传感器","加一个温湿度传感器？","帮我增加温度传感器"])
    expect(parseSensorWish(s)).toBeUndefined();
});

it("只规划时返回自动选型依据、地址与配套去耦，不创建版本或查库",async()=>{
  const plan=await studioChat({text:request,mode:"offline",planOnly:true,projectDir:dir},false,signal(),()=>{});
  expect(plan).toMatchObject({planned:true,mode:"clarification"});
  for(const s of ["AHT20","0x38","0x50","10µF","C440198","C2757850"])expect(plan.answer).toContain(s);
  const missing=await studioChat({text:request,mode:"offline",direct:true},true,signal(),()=>{});
  expect(missing).toMatchObject({planned:false,answer:expect.stringContaining("先打开")});
});

it("直出先给出待核验方案，查库失败时不产生新版或覆盖原件",async()=>{
  const events:string[]=[];
  const source=join(dir,"pcb","PCB1.epcb2"),before=await readFile(source);
  const result=await studioChat({text:request,mode:"offline",direct:true,projectDir:dir},true,signal(),
    ()=>{},undefined,async()=>{throw Error("不应进入副本校验");},undefined,async ids=>{
      events.push("lookup "+ids.join(","));
      return {status:"offline",reason:"离线测试",queriedAt:"fixture",items:[]};
    },preview=>events.push(preview));
  expect(events).toEqual([expect.stringContaining("AHT20"),"lookup C2757850,C440198"]);
  expect(result).toMatchObject({mode:"clarification",answer:expect.stringContaining("原工程未修改")});
  expect(result).not.toHaveProperty("projectDir");
  expect(await readFile(source)).toEqual(before);
});

it("停在未知总线、料号缺失、引脚改变和错误电容，缺少上拉时只补缺的一路",async()=>{
  const p=await planParts(dir,[],{another:false});
  for(const change of [()=>[],(items:LibraryDevice[])=>{items[0]!.symbol.pins![2]!.pinName="SDA";return items;},
    (items:LibraryDevice[])=>{items[1]!.attributes!.Value="1uF";return items;}]){
    await expect(prepareParts(p,async ids=>{
      const r=structuredClone(await sensorLookup(ids));r.items=change(r.items);return r;
    },signal(),()=>{})).rejects.toThrow(/核验|不符/);
  }
  const b=structuredClone(p.b);
  b.components=b.components.filter(c=>c.designator!=="R2");
  expect(planSensor(b,{another:false}).edits.at(-1)).toMatchObject({code:"C119429",ref:"R2",pins:{"2":"SCL"}});
  b.components.find(c=>c.designator==="U1")!.properties.key.supplierId="C99999";
  expect(()=>planSensor(b,{another:false})).toThrow(/无法确认/);
  await expect(planParts(await create("gpio"),[],{another:false})).rejects.toThrow(/总线/);
},30000);

it("自动成组布局布线，连续两次按地址选择不同器件，回读实板焊盘识别接错和缺去耦",async()=>{
  const source=join(dir,"pcb","PCB1.epcb2"),before=await readFile(source);
  let parent=dir;
  for(const another of [false,true]){
    const p=await planParts(parent,[],{another});
    const batches:string[][]=[];
    const starter=await prepareParts(p,async ids=>{batches.push(ids);return sensorLookup(ids);},signal(),()=>{});
    expect(batches).toEqual([another?["C82227","C14663"]:["C2757850","C440198"]]);
    const built=await buildProject(starter,undefined,root,{parentDir:parent});
    parent=built.projectDir;
    await writeFile(join(dirname(parent),"custom-spec.json"),JSON.stringify({locks:p.locks}));
    const after=await inspectProject(parent);
    expect(checkParts(p,starter,after).routing).toEqual(["+3V3","GND","SCL","SDA"]);
    expect((await runNetlistAudit(parent,built.file,undefined,root)).ok).toBe(true);
    expect((await runLocalDrc(parent,built.file)).errors).toBe(0);
    expect(simulateSnapshot(after).checks.find(c=>c.id==="sensor")?.status).toBe("pass");
    expect(boardFacts("温湿度传感器怎么接？",after)).toContain("3 SCL → SCL");
    expect(inspectSensors(after).map(v=>v.address)).toEqual(another?["0x38","0x40"]:["0x38"]);
    expect(()=>planSensor(after,{another:false})).toThrow("已有");
    expect(()=>planSensor(after,{another:true,model:"AHT20"})).toThrow("已占用");
    if(another)expect(()=>planSensor(after,{another:true})).toThrow("已占用");
    after.components=after.components.filter(c=>c.designator!=="C2");
    expect(inspectSensors(after)[0]!.issues.join("")).toContain("去耦");
    const u2=after.components.find(c=>c.designator==="U2")!;
    after.pads.find(p=>p.componentId===u2.id && p.padNumber==="6")!.net="GND";
    expect(inspectSensors(after)[0]!.issues.join("")).toContain("U2.6");
    expect(simulateSnapshot(after).status).toBe("fail");
  }
  expect(await readFile(source)).toEqual(before);
},60000);
async function build(parent:string,text:string){
  const plan=await planParts(parent,edits(text));
  const parts=await prepareParts(plan,lookup,signal(),()=>{});
  const out=await buildProject(parts,undefined,root,{parentDir:parent});
  const after=await inspectProject(out.projectDir);
  const diff=checkParts(plan,parts,after);
  await writeFile(join(dirname(out.projectDir),"custom-spec.json"),JSON.stringify({locks:plan.locks}));
  expect((await runNetlistAudit(out.projectDir,out.file,undefined,root)).ok).toBe(true);
  expect((await runLocalDrc(out.projectDir,out.file)).errors).toBe(0);
  return {plan,parts,diff,after,path:out.projectDir};
}

it("支持料号、位号、逐脚映射和两端网络，不把 3V3 网络当成 3 V 电源",()=>{
  expect(parseWish(command).blocked).toBe(false);
  expect(parseWish("外部 3V 供电").blocked).toBe(true);
  expect(parseWish("13V3 供电").blocked).toBe(true);
  expect(edits("增加 C9 C14663，1脚接+3V3，2脚接GND")).toEqual(edits("添加 C14663 位号 C9 接在 +3V3 和 GND 之间"));
  expect(edits(command)[0]).toMatchObject({ref:"J4",code:"C718241",pins:{"3":"SDA","4":"SCL"}});
  expect(edits("移除 R_CC1")).toEqual([{op:"remove",ref:"R_CC1"}]);
});
it("否定、问句、残缺动作或重复脚号不会被执行",()=>{
  for(const text of ["不要删除 R1","删除 J1 吗？","如果删除 R1","请问能不能增加 C9 C14663"])expect(parsePartEdit(text)).toBeUndefined();
  for(const text of ["新增 C9 C14663，1=GND，1=SCL","删除 R1；删除 R1","删除 R1，再画屏幕","新增 C9 C14663，1=__bad..path"])
    expect(parsePartEdit(text)).toMatchObject({edits:[],error:expect.any(String)});
});
it("预览无需模型或查库，拦截锁定器件、重复位号和孤立端点",async()=>{
  const chat=(text:string)=>studioChat({text,projectDir:dir,planOnly:true,mode:"offline"},false,signal(),()=>{});
  expect(await chat(command)).toMatchObject({planned:true,answer:expect.stringContaining("C718241")});
  expect(await chat("删除 J1")).toMatchObject({planned:false,answer:expect.stringContaining("锁定")});
  expect(await chat("新增 C1 C14663，1=+3V3，2=GND")).toMatchObject({planned:false,answer:expect.stringContaining("已存在")});
  expect(await chat("新增 C9 C14663，1=+3V3，2=GDN")).toMatchObject({planned:false,answer:expect.stringContaining("一个端点")});
  expect(await chat("删除 R9")).toMatchObject({planned:false,answer:expect.stringContaining("未找到")});
});
it("官方几何少脚或多脚必须停下",async()=>{
  for(const pins of ["1=GND","1=GND，2=+3V3，3=SCL"]){
    const p=await planParts(dir,edits("新增 C9 C400087，"+pins));
    await expect(prepareParts(p,lookup,signal(),()=>{})).rejects.toThrow(/脚/);
  }
});
it("四针接口增加后可继续删除，文件回读、自动重布线和跨版本图形对比一致",async()=>{
  const source=join(dir,"pcb","PCB1.epcb2"),before=await readFile(source);
  const a=await build(dir,command);
  expect(a.diff.routing).toEqual(["+3V3","GND","SCL","SDA"]);
  const compare=await compareProject(a.path,undefined);
  expect(compare.changes).toMatchObject([{ref:"J4",kind:"added"}]);
  expect(compare.nets.find(n=>n.net==="SCL")?.to.tracks).toBeGreaterThan(0);
  const r=await build(a.path,"删除 J4");
  expect(r.diff.components).toMatchObject([{key:"J4",kind:"removed"}]);
  expect(visualDiff(a.plan.b,r.after)).toMatchObject({changes:[],nets:[],outlineChanged:false});
  expect(await readFile(source)).toEqual(before);
},30000);
it("新料号仅重布电源和地，保留 SDA 与 SCL，位移和非目标走线会被拦截",async()=>{
  const {plan,parts,after,diff}=await build(dir,"新增 C9 C14663，1=+3V3，2=GND");
  expect(diff.routing).toEqual(["+3V3","GND"]);
  const trace=after.traces.find(t=>t.netName==="SDA")!;
  trace.width!+=1;
  expect(()=>checkParts(plan,parts,after)).toThrow("计划不符");
  after.components[0]!.x!+=1;
  expect(()=>checkParts(plan,parts,after)).toThrow("原件");
},20000);
it("组合新增支持连接两个新器件的中间网络，不能只拆其中一端",async()=>{
  const gpio=await create("gpio");
  const a=await build(gpio,"新增 R9 C714068，1=+3V3，2=TEST_LED；新增 LED9 C598462，1=TEST_LED，2=GPIO2");
  expect(a.after.graph.nets.TEST_LED).toHaveLength(2);
  await expect(planParts(a.path,edits("删除 LED9"))).rejects.toThrow("一个端点");
  const p=await planParts(a.path,edits("删除 R9；删除 LED9"));
  expect(p.remove.size).toBe(2);
},25000);
it("ESP32-S3 仅复用已核对的主控和排针网络，补上两路上拉，并保留无关走线",async()=>{
  const kit=mcuStarter(get("C3013945"),{width:3150,height:1969,layers:2},[...standardIds.map(get),...lib],{regulator:"AP63203"});
  const {projectDir}=await buildProject(kit,undefined,root);
  await writeFile(join(dirname(projectDir),"board-spec.json"),JSON.stringify({locks:{designators:["U1"]}}));
  const p=await planParts(projectDir,[],{another:false});
  expect(p.sensor?.bus).toEqual({SDA:"IO4",SCL:"IO5"});
  expect(p.edits).toHaveLength(4);
  const parts=await prepareParts(p,sensorLookup,signal(),()=>{});
  const out=await buildProject(parts,undefined,root,{parentDir:projectDir});
  const after=await inspectProject(out.projectDir);
  expect(checkParts(p,parts,after).routing).toEqual(["+3V3","GND","IO4","IO5"]);
  expect(after.components.find(c=>c.designator==="C_IN1")!.properties.key.value)
    .toBe(p.b.components.find(c=>c.designator==="C_IN1")!.properties.key.value);
  expect(after.components.find(c=>c.designator===p.sensor!.cap)!.properties.key.value).toBe("10uF");
  expect(inspectSensors(after)[0]?.issues).toEqual([]);
  expect((await runLocalDrc(out.projectDir,out.file)).errors).toBe(0);
  const busy=structuredClone(p.b);
  const pin=busy.pads.find(pad=>pad.net==="IO6")!;
  const q=busy.components.find(c=>c.designator==="U_REG")!;
  pin.componentId=q.id;pin.net="IO4";
  expect(()=>planSensor(busy,{another:false})).toThrow(/已占用/);
},60000);

it("标准板保留原理图分区和锁定主控，新增模块后可以再次改版",async()=>{
  const starter=mcuStarter(get("C3013945"),{width:3150,height:1969,layers:2},[...standardIds.map(get),...lib],{regulator:"AP63203"});
  const {projectDir}=await buildProject(starter,undefined,root);
  await writeFile(join(dirname(projectDir),"board-spec.json"),JSON.stringify({locks:{designators:["U1"]}}));
  const a=await build(projectDir,"新增 C9 C400087，1=+3V3，2=GND");
  const design=JSON.parse(a.parts.raw);
  expect(design.blocks).toHaveLength(6);
  expect(Object.keys(design.sch.frames)).toHaveLength(6);
  expect(design.sch.frames["6"][0]).toBeGreaterThan(design.sch.frames["2"][2]);
  expect(design.sch.frames["6"][1]).toBeGreaterThan(0);
  expect(a.diff.routing).toEqual(["+3V3","GND"]);
  await expect(planParts(a.path,edits("删除 U1"))).rejects.toThrow("已锁定");
  const p=await planParts(a.path,edits("删除 C9"));
  const undo=JSON.parse((await prepareParts(p,lookup,signal(),()=>{})).raw);
  expect(undo.blocks).toHaveLength(5);
  expect(Object.keys(undo.sch.frames)).toHaveLength(5);
},30000);

it("走线端点反转不会被误报为布线变更",async()=>{
  const a=await inspectProject(dir),b=structuredClone(a),t=b.traces[0]!;
  [t.startX,t.endX]=[t.endX,t.startX];
  [t.startY,t.endY]=[t.endY,t.startY];
  const d=visualDiff(a,b);
  expect(d.nets).toEqual([]);
  expect(d.before.routes.some(r=>r.changed)).toBe(false);
  expect(d.after.routes.some(r=>r.changed)).toBe(false);
});
