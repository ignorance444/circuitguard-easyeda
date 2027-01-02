import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { once } from "node:events";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { parseProjectSource, inspectProject, runDrcOnTempCopy, runFormatAudit } from "../src/index.ts";
import { electricalPreflight } from "../src/sim/electricalPreflight.ts";
import { createAppServer, projectPath } from "../src/server/appServer.ts";
import { parseCliHelp, probeCliCapabilities } from "../src/cli/cliCompat.ts";
import * as cli from "../src/cli/lcedaCli.ts";

vi.mock("node:child_process", () => ({execFile:vi.fn()}));
const server = createAppServer();
let dir: string, url: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(),"cg-zip-"));
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("测试端口不可用");
  url = "http://127.0.0.1:" + address.port + "/api/project/";
});
afterEach(() => { vi.restoreAllMocks(); vi.resetAllMocks(); });
afterAll(async () => {
  server.close();
  await rm(dir,{recursive:true,force:true});
});

const board = (uuid:string, ref:string) => [
  '{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"'+uuid+'"}|',
  '{"type":"COMPONENT","id":"c"}||{"attrs":{"Designator":"'+ref+'"}}|',
  '{"type":"PAD","id":"p"}||{"layerId":1,"centerX":5,"centerY":2,"netName":"VCC","defaultPad":{"width":2}}|',
].join("\n");
const sch = '{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"s"}|';
const files = {"project.json":'{"name":"示例","format":"archive"}',"sch/x/P1.esch2":sch,"abc.epcb2":board("a","R1")};

function zip(items:Record<string,string>, method=0) {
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

async function archive(bytes:Buffer) {
  const path = join(dir,"测试.epro2");
  await writeFile(path,bytes);
  return path;
}
function respond(stdout:string, error:object|null=null) {
  vi.mocked(execFile).mockImplementationOnce((...args:unknown[])=>{
    (args.at(-1) as Function)(error,stdout,"");
    return {} as ReturnType<typeof execFile>;
  });
}

it.each([0,8])("ZIP 方法 %i 支持内存解析、预览、BOM 和 JSON/SSE 预检",async method=>{
  const bytes = zip(files,method);
  const path = await archive(bytes);
  expect(await projectPath(path)).toBe(path);
  const project = await parseProjectSource(path);
  expect(project.index.name).toBe("示例");
  expect(project.schematics[0]?.documents[0]?.uuid).toBe("s");
  expect(project.pcbs).toHaveLength(1);
  const snapshot = await inspectProject(path);
  expect(snapshot).toMatchObject({pcbCount:1,pcbIndex:1,uuid:"a",previewHint:"仅简化预览，超出 2 层直插范围"});
  const findings = electricalPreflight(snapshot);
  expect(findings.some(f=>f.title==="单端网络")).toBe(true);
  const bom = await fetch(url+"export-bom?format=json&projectDir="+encodeURIComponent(path));
  expect(await bom.json()).toMatchObject([{designator:"R1"}]);
  expect(execFile).not.toHaveBeenCalled();
  for (const endpoint of ["simulate","simulate-stream"]) {
    respond("",{code:"ENOENT"});
    const response = await fetch(url+endpoint,{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({projectDir:path})});
    if (endpoint==="simulate") expect(await response.json()).toMatchObject({findings});
    else expect(await response.text()).toContain("event: result");
  }
  expect(await readFile(path)).toEqual(bytes);
});

it("按索引归类无后缀 UUID，选择 PCB 后 BOM 同步切换",async()=>{
  const path = await archive(zip({...files,"project.json":'{"profile":{"pcbs":{"b":{}}}}',b:board("b","C2")}));
  expect(await inspectProject(path)).toMatchObject({pcbIndex:1,pcbCount:2,pcbUuids:["a","b"]});
  expect(await inspectProject(path,"b")).toMatchObject({pcbIndex:2,uuid:"b"});
  await expect(inspectProject(path,"missing")).rejects.toThrow("指定");
  const bom = await fetch(url+"export-bom?pcbUuid=b&projectDir="+encodeURIComponent(path));
  expect(await bom.text()).toContain("C2");
});

it.each(["../evil.esch2","/abs.epcb2","C:/x.epcb2","sch\\..\\x","sch/NUL.esch2","x:stream"])(
  "任何条目含不安全路径 %s 都拒绝",async name=>{
    await expect(parseProjectSource(await archive(zip({...files,[name]:""})))).rejects.toThrow("路径");
  });

it("加密、本地头和中央目录不符、符号链接、损坏及超大膨胀比均拒绝",async()=>{
  const z = zip(files);
  const cd = z.readUInt32LE(z.length-6);
  for (const [offset,flag,message] of [[6,1,"已加密"],[cd+8,1,"已加密"],[cd+40,0xa000,"符号链接"],
      [8,8,"损坏"],[45,65535,"损坏"]] as const) {
    const bad = Buffer.from(z);
    bad.writeUInt16LE(flag,offset);
    await expect(parseProjectSource(await archive(bad))).rejects.toThrow(message);
  }
  await expect(parseProjectSource(await archive(z.subarray(0,-6)))).rejects.toThrow("损坏");
  await expect(parseProjectSource(await archive(zip({"x.epcb2":"x".repeat(200000)},8)))).rejects.toThrow("膨胀比");
});

it("格式校验使用规范化副本，打开失败返回原因并清理",async()=>{
  const bytes = zip(files,8), path = await archive(bytes);
  const validate = vi.spyOn(cli,"formatValidate").mockImplementation(async file=>{
    expect(existsSync(file)).toBe(true);
    return {ok:true,value:{ok:true,problems:[]}};
  });
  expect((await runFormatAudit(path)).files).toHaveLength(2);
  for (const [file] of validate.mock.calls) expect(existsSync(file)).toBe(false);
  const open = vi.spyOn(cli,"openProject").mockImplementation(async index=>{
    expect(await parseProjectSource(index)).toMatchObject({index:{format:"folder"}});
    throw new Error("缺少 profile");
  });
  await expect(runDrcOnTempCopy(path)).rejects.toThrow(/epro2.*缺少 profile/);
  expect(existsSync(open.mock.calls[0]![0])).toBe(false);
  expect(await readFile(path)).toEqual(bytes);
});

it("支持真实 V3/V4 导出的 project2.json + .epru 格式",async()=>{
  const rec = (type:string,id:string,data:unknown)=>JSON.stringify({type,id})+"||"+JSON.stringify(data)+"|\n";
  const epru =
    rec("DOCHEAD","fp",{docType:"FOOTPRINT",uuid:"fp1"})+
    rec("META","m",{title:"R0603"})+
    rec("DOCHEAD","p",{docType:"PCB",uuid:"p1"})+
    rec("COMPONENT","c1",{attrs:{Designator:"R1"}})+
    rec("LINE","l1",{layerId:1,startX:0,startY:0,endX:100,endY:0,width:10,netName:"V5"});
  const file = await archive(zip({"project2.json":JSON.stringify({title:"真实V3归档"}),"board.epru":epru}));
  const board = await inspectProject(file);
  expect(board.name).toBe("真实V3归档");
  expect(board.components.length).toBe(1);
  expect(board.kpi.traceCount).toBe(1);
  expect(board.layers.some(l=>l.id===1 && l.kind==="copper")).toBe(true);
});

it("限制条目数、单文件长度和伪造的解压长度",async()=>{
  const z = zip(files,8);
  const cd = z.readUInt32LE(z.length-6);
  const tooMany = Buffer.from(z);
  tooMany.writeUInt16LE(4097,z.length-14);
  tooMany.writeUInt16LE(4097,z.length-12);
  await expect(parseProjectSource(await archive(tooMany))).rejects.toThrow("4096");
  z.writeUInt32LE(96*1024*1024+1,cd+24);
  await expect(parseProjectSource(await archive(z))).rejects.toThrow("解压上限");
  z.writeUInt32LE(2,cd+24);
  z.writeUInt32LE(2,22);
  await expect(parseProjectSource(await archive(z))).rejects.toThrow("损坏");
});

it("多层板预览不展开多页原理图，保留全部器件",async()=>{
  const rows = Array.from({length:3000},(_,i)=>'{"type":"COMPONENT","id":'+i+'}||{"attrs":{"Designator":"R'+i+'"}}|');
  const path = await archive(zip({"project.json":'{"documents":[{"docType":"PCB","uuid":"abc"}]}',
    abc:['{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"abc"}|',
      '{"type":"LAYER","id":"15"}||{"layerType":"INNER_SIGNAL","use":true}|',...rows].join("\n"),
    "A.esch2":sch,"B.esch2":"不应在 PCB 预览时解析此页"},8));
  expect(await inspectProject(path)).toMatchObject({previewHint:"仅简化预览，超出 2 层直插范围",kpi:{componentCount:3000}});
  await expect(parseProjectSource(path)).rejects.toThrow("B.esch2");
});

it("合并副本检查时只发一次调用，逐脚核对读回结果，回读不符时同步失败",async()=>{
  const path=await archive(zip(files));
  const open=vi.spyOn(cli,"openProject").mockResolvedValue({ok:true,value:{sessionId:"batch"}});
  vi.spyOn(cli,"listSessions").mockImplementation(async()=>({ok:true,value:[{
    sessionId:"batch",origin:"cli",headless:true,status:"alive",path:open.mock.lastCall![0],
  }]}));
  const close=vi.spyOn(cli,"closeSession").mockResolvedValue({ok:true,value:{status:"closed"}});
  let active="",actual="GND";
  const expected=[{id:"U2",pins:{"1":"NC","2":"GND"},padCount:2}];
  const eda={
    dmt_Pcb:{getAllPcbsInfo:()=>[{uuid:"pcb"}]},
    dmt_Schematic:{getAllSchematicPagesInfo:()=>[{uuid:"sch"}]},
    dmt_EditorControl:{openDocument:(id:string)=>id,waitForDocumentReady:()=>true,
      activateDocument:(id:string)=>{active=id;return true;}},
    dmt_SelectControl:{getCurrentDocumentInfo:()=>({uuid:active,tabId:active})},
    sch_Drc:{check:()=>{expect(active).toBe("sch");return [];}},
    pcb_Document:{importChanges:vi.fn(()=>active==="pcb")},
    pcb_Drc:{check:vi.fn(()=>[])},
    pcb_PrimitiveComponent:{getAll:()=>[{getState_Designator:()=>"U2",getState_PrimitiveId:()=>"unit"}],
      getAllPinsByPrimitiveId:()=>[1,2]},
    pcb_ManufactureData:{getNetlistFile:()=>({text:()=>JSON.stringify({components:{unit:{
      props:{Designator:"U2"},pinInfoMap:{"1":{net:""},"2":{net:actual}}
    }}})})},
  };
  const invoke=vi.spyOn(cli,"invokeCode").mockImplementation(async (_,code)=>({
    ok:true,value:await new Function("eda","return (async()=>{"+code+"})()")(eda),
  }));
  const run=()=>runDrcOnTempCopy(path,undefined,undefined,expected);
  expect(await run()).toMatchObject({erc:[{problems:[]}],sync:{ok:true},drc:{uuid:"pcb",problems:[]}});
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(eda.pcb_Document.importChanges).toHaveBeenCalledWith(undefined,true);
  expect(eda.pcb_Drc.check).toHaveBeenCalledWith(true,true,true);
  actual="SCL";
  expect((await run()).sync).toMatchObject({ok:false,error:expect.stringContaining("引脚网络不符")});
  expect(close).toHaveBeenCalledTimes(2);
});

it("编辑器缺失 ERC 和同步接口时仍执行 DRC，缺少 PCB 列表仍检查 ERC",async()=>{
  const path = await archive(zip(files));
  const open = vi.spyOn(cli,"openProject").mockResolvedValue({ok:true,value:{sessionId:"mine"}});
  vi.spyOn(cli,"listSessions").mockImplementation(async()=>({ok:true,value:[{
    sessionId:"mine",origin:"cli",headless:true,status:"alive",path:open.mock.lastCall![0],
  }]}));
  const close = vi.spyOn(cli,"closeSession").mockResolvedValue({ok:true,value:true});
  const eda:Record<string,unknown> = {
    dmt_Pcb:{getAllPcbsInfo:()=>[{uuid:"a"}]},
    dmt_Schematic:{getAllSchematicPagesInfo:()=>[{uuid:"s"}]},
    dmt_EditorControl:{openDocument:()=>1,waitForDocumentReady:()=>true,activateDocument:()=>true},
    dmt_SelectControl:{getCurrentDocumentInfo:()=>({uuid:"a",tabId:1})},
    pcb_Drc:{check:()=>["issue"]},
  };
  vi.spyOn(cli,"invokeCode").mockImplementation(async (_,code)=>({
    ok:true,value:await new Function("eda","return (async()=>{"+code+"})()")(eda),
  }));
  const report = await runDrcOnTempCopy(path);
  expect(report.erc[0]?.error).toContain("sch_Drc.check");
  expect(report.sync.error).toContain("importChanges");
  expect(report.drc.problems).toEqual(["issue"]);
  delete eda.dmt_Pcb;
  eda.sch_Drc = {check:()=>["erc"]};
  eda.dmt_SelectControl = {getCurrentDocumentInfo:()=>({uuid:"s",tabId:1})};
  const partial = await runDrcOnTempCopy(path);
  expect(partial.erc[0]?.problems).toEqual(["erc"]);
  expect(partial.drc.error).toContain("getAllPcbsInfo");
  expect(close).toHaveBeenCalledTimes(2);
});

const help = "JLCEDA Pro 4.1.140.8cc86230\n  doctor\n  session/\n    list\n    close\n  open\n  invoke\n  format/\n    validate\n  --mcp stdio";
it("识别旧版缺失能力和新版分组命令，忽略新增命令与说明中的关键字",()=>{
  expect(parseCliHelp("Pro 4.1.128\n  doctor   invoke help\n  session list")).toMatchObject({
    version:"4.1.128",commands:{doctor:true,"session.list":true,invoke:false,"format.validate":false}});
  expect(parseCliHelp(help+"\n  something-new")).toMatchObject({
    version:"4.1.140.8cc86230",commands:{"format.validate":true,mcp:true}});
});
it("复用探测结果，文件大小或修改时间变化即重探测",async()=>{
  const path = join(dir,"mock.exe");
  await writeFile(path,"a");
  for (const version of ["4.1.140","4.2.0","5.0.0"]) {
    if (version==="4.2.0") await writeFile(path,"ab");
    if (version==="5.0.0") await utimes(path,1,1);
    respond(help.replace("4.1.140",version));
    respond('{"ok":true,"value":{"connected":true,"versionMatch":true}}');
    const status = await probeCliCapabilities(path);
    expect(status).toMatchObject({version:version+".8cc86230",status:"ok"});
    expect(await probeCliCapabilities(path)).toEqual(status);
  }
  expect(execFile).toHaveBeenCalledTimes(6);
});
it("doctor 和 session list 超时提示仅处理无窗口进程",async()=>{
  respond(help); respond("",{killed:true});
  expect(await probeCliCapabilities(join(dir,"slow.exe"))).toMatchObject({status:"timeout",hint:expect.stringContaining(cli.timeoutHint)});
  respond('{"ok":false,"error":{"code":"REQUEST_TIMEOUT"}}');
  await expect(cli.listSessions()).rejects.toThrow(cli.timeoutHint);
});
