import {afterEach,expect,it,vi} from "vitest";
import {once} from "node:events";
import {mkdir,mkdtemp,readFile,readdir,rename,rm,symlink,writeFile} from "node:fs/promises";
import {basename,dirname,join,resolve,sep} from "node:path";
import {chatHistory} from "../public/chatHistory.js";
import * as codex from "../src/agent/codexBridge.ts";
import {studioChat} from "../src/agent/studioChat.ts";
import * as cli from "../src/cli/lcedaCli.ts";
import type {LibraryDevice} from "../src/cli/libraryLookup.ts";
import {createAppServer} from "../src/server/appServer.ts";
import {buildProject,runNetlistAudit} from "../src/toolkit/eprj3Toolkit.ts";
import {createBoardDirectory,scanArchive} from "../src/toolkit/boardArchive.ts";
import {mcuStarter} from "../src/toolkit/mcuStarterBuilder.ts";
import {companionIds} from "../src/toolkit/standardPower.ts";
import fixture from "./fixtures/task036.json";
import micro from "./fixtures/task038-C2688802.json";

afterEach(()=>vi.restoreAllMocks());
const devices=fixture.map(({metadata,pins,pads})=>({
  ...metadata,
  symbol:{unit:"10mil",pins:pins.map(([pinNumber,pinName,direction,x,y,length,rotation])=>
    ({pinNumber,pinName,direction,x,y,length,rotation}))},
  footprint:{unit:"mil",pads:pads.map(([padNumber,x,y,width,height,rotation,shape,layerIds,holeDiameter,holeType,slotSize,polygon])=>
    ({padNumber,x,y,width,height,rotation,shape,layerIds,holeDiameter,holeType,slotSize,polygon,plated:true}))},
})) as LibraryDevice[];
devices.push(micro as LibraryDevice);

it("真实建板与改版按板型递增，保留旧版并限制新旧网表报告路径",async()=>{
  const root=await mkdtemp(resolve(".task039-"));
  const get=(id:string)=>devices.find(d=>d.supplierId===id)!;
  const make=(usbConnector:"type-c"|"micro-usb")=>buildProject(mcuStarter(get("C3013945"),
    {width:3150,height:1969,layers:2},companionIds({usbConnector}).map(get),{usbConnector}),undefined,root);
  try {
    const first=await make("type-c");
    const before=await readFile(first.file,"utf8");
    const second=await make("micro-usb");
    expect(dirname(dirname(second.file))).toBe(join(root,"ESP32-S3"));
    expect(basename(dirname(first.file))).toMatch(/^ESP32-S3_v1_TypeC_\d{8}-\d{4}$/);
    expect(basename(dirname(second.file))).toMatch(/^ESP32-S3_v2_MicroUSB_\d{8}-\d{4}$/);
    expect(JSON.parse(await readFile(join(dirname(second.file),"board-meta.json"),"utf8"))).toMatchObject({
      title:"ESP32-S3 · Micro-USB",family:"ESP32-S3",version:2,connector:"Micro-USB",chipId:"C3013945",
      boardMm:{width:80,height:50},layers:2,voltage:3.3,createdAt:expect.any(String)});
    expect((await scanArchive(root)).groups[0]!.projects.map(p=>p.version)).toEqual([2,1]);
    expect(await readFile(first.file,"utf8")).toBe(before);
    await expect(runNetlistAudit(second.projectDir,dirname(second.file)+sep+".."+sep+basename(dirname(second.file))+sep+"design.json",undefined,root)).rejects.toThrow();
    expect((await runNetlistAudit(second.projectDir,second.file,undefined,root)).ok).toBe(true);
    const old=join(root,"Board-ABC123");
    await rename(dirname(first.file),old);
    expect((await runNetlistAudit(join(old,"project"),join(old,"design.json"),undefined,root)).ok).toBe(true);
    for (const name of ["..","a..b","D:temp","aux","LPT1","a/b","a\\b"])
      await expect(createBoardDirectory(root,{name})).rejects.toThrow();
    await symlink(old,join(root,"STM32F103C8T6"),"junction");
    await expect(createBoardDirectory(root,{name:"STM32F103C8T6"})).rejects.toThrow();
  } finally {await rm(root,{recursive:true,force:true});}
},60000);

it("归档接口只在显式整理时移动，跳过链接、在用工程与异常目录，不覆盖已有版本",async()=>{
  const outputRoot=await mkdtemp(resolve(".task039-"));
  const server=createAppServer().listen(0,"127.0.0.1");
  async function sample(id:string,name="MCU_C3013945") {
    const dir=join(outputRoot,"Board-"+id);
    await mkdir(join(dir,"project"),{recursive:true});
    await writeFile(join(dir,"project","x.eprj3"),JSON.stringify({name,format:"folder"}));
    await writeFile(join(dir,"design.json"),JSON.stringify({name,parts:name==="timer_dip"?[]:[{id:"USB1",supplierId:"C165948"}]}));
    return dir;
  }
  try {
    await once(server,"listening");
    const address=server.address();
    if (!address || typeof address==="string") throw Error();
    const url="http://127.0.0.1:"+address.port+"/api/projects/archive";
    const source=await sample("123456"), other=await sample("654321","timer_dip");
    const open=await sample("active"),session=await sample("inuse1");
    const link=await sample("nested");
    await symlink(open,join(link,"project","sub"),"junction");
    await symlink(open,join(outputRoot,"Board-linked"),"junction");
    const existing=join(outputRoot,"ESP32-S3","ESP32-S3_v1_TypeC_20260101-1000");
    await mkdir(existing,{recursive:true});
    await writeFile(join(existing,"keep"),"untouched");
    const list=vi.spyOn(cli,"listSessions").mockResolvedValue({ok:true,value:[
      {path:join(session,"project","x.eprj3"),sessionId:"other",origin:"cli",status:"open",headless:false}
    ]});
    const get=async()=> (await fetch(url+"?outputRoot="+encodeURIComponent(outputRoot))).json();
    expect((await get()).groups.map((g:{family:string})=>g.family)).toEqual(expect.arrayContaining(["ESP32-S3","555 定时"]));
    expect(list).not.toHaveBeenCalled();
    expect(await readdir(source)).toContain("project");
    expect((await fetch(url+"?outputRoot="+encodeURIComponent(outputRoot+sep+".."))).status).toBe(400);
    const response=await fetch(url+"-legacy",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({outputRoot,projectDir:join(open,"project")})});
    expect(response.status).toBe(200);
    const {moved,skipped}=await response.json();
    expect(moved).toHaveLength(2);
    expect(skipped.sort()).toEqual(["Board-active","Board-inuse1","Board-linked","Board-nested"]);
    expect(moved).toContainEqual({from:join(source,"project"),to:expect.stringContaining("ESP32-S3_v2_TypeC_")});
    expect(moved).toContainEqual({from:join(other,"project"),to:expect.stringContaining("555定时_v1_直插_")});
    for (const {to} of moved) expect(await readdir(to)).toContain("x.eprj3");
    expect(await readFile(join(existing,"keep"),"utf8")).toBe("untouched");
    expect((await get()).groups.flatMap((g:any)=>g.projects).filter((p:any)=>!p.legacy)).toHaveLength(2);
  } finally {server.close(); await rm(outputRoot,{recursive:true,force:true});}
});

it("旧对话恢复、版本快照、磁盘去重、三区分组与手工标题",()=>{
  const h=chatHistory([{id:"old",title:"帮我画一块stm32",messages:[],projectDir:"/Board-123456/project"}]);
  h.setProjects([{projectDir:"/Board-123456/project",family:"STM32F103C8T6",title:"STM32F103C8T6 · Type-C"}]);
  h.append("帮我画一块esp32",true);
  h.update({},"","/ESP32-S3/ESP32-S3_v1_TypeC_20261229-1650/project");
  expect(h.current.title).toBe("ESP32-S3 · Type-C");
  h.append("换口",true);
  h.append("已完成",false);
  h.update({},"","/ESP32-S3/ESP32-S3_v2_MicroUSB_20261229-1651/project");
  expect(h.current).toMatchObject({version:2,title:"ESP32-S3 · Micro-USB"});
  expect(h.sections().groups.get("ESP32-S3")).toHaveLength(2);
  expect(h.sections().groups.get("ESP32-S3")[1].messages.map((m:{text:string})=>m.text)).toEqual(["帮我画一块esp32"]);
  expect(h.sections().groups.get("STM32F103C8T6")).toHaveLength(1);
  h.select();
  h.append("问答",true);
  expect(h.sections().recent).toHaveLength(1);
  h.rename("old","调试板");
  h.archive("old");
  expect(h.sections().groups.has("STM32F103C8T6")).toBe(false);
  expect(h.sections().archived[0].title).toBe("调试板");
  const restored=chatHistory(JSON.parse(JSON.stringify(h.entries)));
  restored.archive("old",false);
  restored.relocate([{from:"/Board-123456/project",to:"/STM32F103C8T6/STM32F103C8T6_v1_TypeC_20261229-1700/project"}]);
  expect(restored.select("old")).toMatchObject({title:"调试板",archived:false,version:1});
  expect(restored.sections().archived).toHaveLength(0);
});

it("仅磁盘上的工程归档后删除记录，工程仍可重新预览",()=>{
  const h=chatHistory([]);
  h.setProjects([{projectDir:"/Board-abcdef/project",family:"555 定时",title:"555 定时 · 直插"}]);
  const {id}=h.sections().groups.get("555 定时")[0];
  h.archive(id);
  expect(h.sections().archived).toHaveLength(1);
  h.remove(id);
  expect(h.sections().archived).toHaveLength(0);
  expect(h.sections().groups.get("555 定时")[0].projectDir).toBe("/Board-abcdef/project");
});

it.each([false,true])("未知板名隐藏内部工具限制并请求脚序，build=%s",async build=>{
  const ask=vi.spyOn(codex,"askCodex").mockResolvedValue({mode:"gpt",model:"test",text:"当前禁止调用工具，无法通过嘉立创官方 CLI 查询核实"});
  const r=await studioChat({text:"嘉立创的筑基板大板",confirmed:true},build,new AbortController().signal,vi.fn());
  expect(ask.mock.calls[0]![0]).toContain("禁止输出「当前禁止调用工具」");
  expect(r.answer).not.toMatch(/禁止调用工具|无法调用工具|无法通过系统命令|CLI/);
  expect(r.answer).toMatch(/型号.*排针脚序.*链接/);
});
