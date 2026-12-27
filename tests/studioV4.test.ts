import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { once } from "node:events";
import { askCodex, detectCodex, modelName } from "../src/agent/codexBridge.ts";
import { calcImpedance, calcTraceWidth, calcWidthForImpedance } from "../src/toolkit/pcbCalculators.ts";
import { buildProject, intakeCheck, parseDesign, runLocalDrc } from "../src/toolkit/eprj3Toolkit.ts";
import { designRules } from "../src/toolkit/designRules.ts";
import { inspectProject } from "../src/semantic/inspectBoard.ts";
import { electricalPreflight } from "../src/sim/electricalPreflight.ts";
import { importProject, projectPath, requireCliProject } from "../src/parser/projectImporter.ts";
import { createAppServer } from "../src/server/appServer.ts";

const server = createAppServer();
let dir:string, url:string;
beforeAll(async()=>{
  dir=await mkdtemp(join(tmpdir(),"cg-v4-"));
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const addr=server.address();
  if (!addr || typeof addr==="string") throw Error();
  url="http://127.0.0.1:"+addr.port;
});
afterAll(async()=>{server.close();await rm(dir,{recursive:true,force:true});});
async function file(name:string,data:string|Buffer) {
  const path=join(dir,name);
  await writeFile(path,data);
  return path;
}
const post=(path:string,data:unknown)=>fetch(url+"/api/"+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data)});
const record=(type:string,id:string,data:unknown)=>JSON.stringify({type,id})+"||"+JSON.stringify(data)+"|\n";
const sch=record("DOCHEAD","s",{docType:"SCH_PAGE",uuid:"s"})+record("COMPONENT","a",{attrs:{Designator:"J1"}})+record("ATTR","n",{key:"NET",value:"VCC"});
const pcb=record("DOCHEAD","p",{docType:"PCB",uuid:"p"})+record("COMPONENT","a",{attrs:{Designator:"U1"}})+
  record("COMPONENT","j",{attrs:{Designator:"J1"}})+record("PAD","h",{centerX:30,centerY:45,hole:{width:50,height:50}})+
  record("PAD","p1",{centerX:150,centerY:150,defaultPad:{width:80},netName:"VCC"})+
  record("STRING","txt",{layerId:3,x:150,y:150,text:"J1"})+record("POLY","edge",{layerId:11,path:["R",0,2000,5000,2000]})+
  record("LINE","l",{layerId:1,width:16,startX:150,startY:150,endX:400,endY:150});

it("探测本机 CLI 或报告缺失，离线模式无需登录",async()=>{
  const cli=await detectCodex();
  if (cli) expect(cli.version).toMatch(/^codex-cli /);
  expect(await askCodex("测试",{offline:true})).toMatchObject({mode:"offline"});
  expect(()=>modelName("--sandbox")).toThrow("模型");
  await expect(askCodex("测试",{signal:AbortSignal.abort()})).rejects.toMatchObject({name:"AbortError"});
},25000);
it("缺少 Codex 时自动回退，不启动模型",async()=>{
  vi.stubEnv("PATH",dir);
  vi.stubEnv("CODEX_CLI_PATH",join(dir,"missing-codex"));
  try {
    expect(await detectCodex()).toBeUndefined();
    const result=await askCodex("LED");
    expect(result).toMatchObject({mode:"offline",reason:expect.stringContaining("未找到")});
    const text=await (await post("chat/stream",{text:"5V LED 黑油沉金"})).text();
    expect(text).toContain('"mode":"offline"');
    expect(text).toContain('"surfaceFinish":"enig"');
  } finally { vi.unstubAllEnvs(); }
});
it("IPC-2221 返回 mil 和 mm，内层需要更宽",()=>{
  const one=calcTraceWidth({current:1});
  // 1 oz 采用上游默认的 1.4 mil。用正向公式复算允许电流。
  expect(.048*10**.44*(one.mil*1.4)**.725).toBeCloseTo(1,3);
  expect(one.mm).toBeCloseTo(one.mil*.0254,3);
  expect(calcTraceWidth({current:1,layer:"internal"}).mil).toBeGreaterThan(one.mil);
  expect(()=>calcTraceWidth({current:0})).toThrow();
});
it.each(["microstrip","stripline","diff_microstrip","diff_stripline"] as const)("阻抗反算 %s",type=>{
  const params={type,height:30,spacing:4,width:7};
  const z=calcImpedance(params).impedance;
  expect(calcWidthForImpedance({...params,targetImpedance:z}).width).toBeCloseTo(7,1);
});
it("单 PCB 解析真实走线和孔，手焊规则进入电气预检",async()=>{
  const board=await inspectProject(await file("only.epcb2",pcb));
  expect(board.kpi.traceCount).toBe(1);
  board.graph.nets.VCC=[{componentId:"a",designator:"U1",padNumber:"1"}];
  const findings=designRules(board);
  expect(findings.map(f=>f.title)).toEqual(expect.arrayContaining(["免费打样尺寸参考","安装孔靠近板边","丝印可能压焊盘","电源去耦复核","极性标识复核","接插件防反插与可达性"]));
  expect(electricalPreflight(board)).toEqual(expect.arrayContaining(findings));
  await expect(requireCliProject(board.projectDir)).rejects.toThrow("只读");
});
it("原理图仅统计器件和标注网络",async()=>{
  const b=await inspectProject(await file("only.esch2",sch));
  expect(b).toMatchObject({pcbCount:0,kpi:{componentCount:1,netCount:1}});
  expect(b.graph.nets.VCC).toEqual([]);
});
it("V2 工程名与可识别文档兼容只读",async()=>{
  const old=await file("old.epro",zip({"PCB/LED.epcb":'["DOCTYPE","PCB","1.0"]'}));
  expect((await importProject(old)).index.legacyDocuments).toEqual(["LED.epcb"]);
  const path=await file("demo.epro",zip({"project.json":'{"name":"旧板"}',"doc.epcb2":pcb}));
  expect(await inspectProject(path)).toMatchObject({name:"旧板",importLabel:"V2 兼容只读"});
  const meta=await file("meta.epro",zip({"project.json":'{"title":"旧板"}'}));
  expect(await inspectProject(meta)).toMatchObject({name:"旧板",pcbCount:0});
  await expect(importProject(await file("unknown.epro",zip({"x":"?"})))).rejects.toThrow("另存为(本地)");
});
it("ZIP 识别文件夹、嵌套 epro2 和文档对",async()=>{
  for(const entries of [{"dir/index.eprj3":'{"name":"板","format":"folder"}',"dir/pcb/a.epcb2":pcb},
    {"board.epro2":zip({"x.epcb2":pcb})},{"x.esch2":sch,"x.epcb2":pcb}]) {
    const b=await inspectProject(await file("test.zip",zip(entries)));
    expect(b).toMatchObject({readOnly:true,kpi:{traceCount:1}});
  }
});
it.each(["../bad","C:/bad","a/CON","sub\\dir","/abs"])("拒绝嵌套归档不安全路径 %s",async bad=>{
  const path=await file("unsafe.zip",zip({"x.epro2":zip({[bad]:"","x.epcb2":pcb})}));
  await expect(importProject(path)).rejects.toThrow("不安全路径");
});
it("拒绝单边 ZIP 和伪装文档",async()=>{
  await expect(importProject(await file("one.zip",zip({"x.epcb2":pcb})))).rejects.toThrow("成对");
  await expect(importProject(await file("bad.esch2",pcb))).rejects.toThrow("匹配");
});
it.each(["eprj","eprj2"])("按文件头区分 SQLite %s",async ext=>{
  await expect(projectPath(await file("db."+ext,"SQLite format 3\0"))).rejects.toThrow("SQLite");
  await expect(projectPath(await file("no."+ext,"not a db"))).rejects.toThrow("文件头");
});
it("用参数数组运行 intake，拒绝缺失工程和危险设计",async()=>{
  const path=await file("a & b.json",JSON.stringify({function:"LED",power:{input:"5V DC"}}));
  expect((await intakeCheck(path)).ready).toBe(true);
  await expect(runLocalDrc(join(dir,"missing & exit"))).rejects.toThrow("drc.js");
  await expect(buildProject("{}")).rejects.toThrow("已布线");
  const design={name:"../x",board:{layers:2},parts:[{ic:"X"}],sch:{place:{}},pcb:{place:{},tracks:[1]}};
  expect(()=>parseDesign(JSON.stringify(design))).toThrow("路径");
  expect(()=>parseDesign(JSON.stringify({...design,name:"x"}))).toThrow("字段");
},15000);
it("仅提供白名单图片，建板需确认",async()=>{
  expect((await fetch(url+"/assets/pcb-hero-rgba.png")).headers.get("content-type")).toBe("image/png");
  expect((await fetch(url+"/assets/icon.ico")).ok).toBe(false);
  expect(await (await post("project/build-from-wish",{text:"LED"})).text()).toContain("明确点击");
});
it("离线 SSE 保留工艺，计算器和对话使用相同单位",async()=>{
  const response=await (await post("chat/stream",{text:"黑油沉金，彩色丝印",mode:"offline"})).text();
  expect(response).toContain("event: progress");
  expect(response).toContain('"solderMaskColor":"black"');
  expect(response).toContain('"surfaceFinish":"enig"');
  const calc=await (await post("toolkit/calc",{kind:"traceWidth",current:1})).json();
  const chat=await (await post("chat/stream",{text:"1A 电流 1oz 需要多宽线"})).text();
  expect(chat).toContain(calc.mil+" mil");
  expect(chat).toContain(calc.mm+" mm");
});

function zip(items:Record<string,string|Buffer>, method=0) {
  const local: Buffer[] = [], central: Buffer[] = [];
  let offset = 0;
  for (const [path,text] of Object.entries(items)) {
    const name = Buffer.from(path), bytes = Buffer.from(text);
    const body = method ? deflateRawSync(bytes) : bytes;
    let crc = -1;
    for (const b of bytes) {
      crc ^= b;
      for (let i=0;i<8;i++) crc = (crc>>>1) ^ ((crc&1) ? 0xedb88320 : 0);
    }
    const h = Buffer.alloc(30), c = Buffer.alloc(46);
    h.writeUInt32LE(0x04034b50); h.writeUInt16LE(20,4); h.writeUInt16LE(method,8);
    h.writeUInt32LE(~crc>>>0,14); h.writeUInt32LE(body.length,18);
    h.writeUInt32LE(bytes.length,22); h.writeUInt16LE(name.length,26);
    c.writeUInt32LE(0x02014b50); c.writeUInt16LE(0x314,4); h.copy(c,6,4,30); c.writeUInt32LE(offset,42);
    local.push(h,name,body); central.push(c,name);
    offset += h.length+name.length+body.length;
  }
  const end = Buffer.alloc(22), cd = Buffer.concat(central);
  end.writeUInt32LE(0x06054b50); end.writeUInt16LE(central.length/2,8); end.writeUInt16LE(central.length/2,10);
  end.writeUInt32LE(cd.length,12); end.writeUInt32LE(offset,16);
  return Buffer.concat([...local,cd,end]);
}

