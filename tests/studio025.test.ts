import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { renderMarkdown } from "../public/markdown.js";
import { pcbOrderSchema } from "../src/config/pcbOrderSchema.ts";
import { inspectProject } from "../src/semantic/inspectBoard.ts";
import { studioChat } from "../src/agent/studioChat.ts";
import * as codex from "../src/agent/codexBridge.ts";
import * as cli from "../src/cli/lcedaCli.ts";
import { createAppServer } from "../src/server/appServer.ts";

const record=(type:string,id:string,data:unknown)=>JSON.stringify({type,id})+"||"+JSON.stringify(data)+"|\n";
const pad=(id:string,x:number)=>record("PAD",id,{centerX:x,centerY:0,num:id,defaultPad:{width:50,height:50}});
const component=(id:string,footprint:string)=>record("COMPONENT",id,{x:0,y:0,attrs:{Footprint:footprint,Designator:id}});
const pcb=record("DOCHEAD","f",{docType:"FOOTPRINT",uuid:"f"})+pad("1",0)+pad("2",100)+
  record("POLY","s",{layerId:3,path:[0,0,"L",100,0,100,50,0,0]})+
  record("POLY","body",{layerId:48,path:["R",0,50,100,50]})+
  record("DOCHEAD","g",{docType:"FOOTPRINT",uuid:"g"})+pad("3",0)+pad("4",120)+
  record("DOCHEAD","p",{docType:"PCB",uuid:"p"})+component("R1","f")+component("R2","g")+
  record("PAD","h",{centerX:10,centerY:20,hole:{width:30,height:30},plated:false})+
  record("POLY","edge",{layerId:11,path:["R",0,1000,2000,1000,0,0]});
let dir:string, file:string, url:string;
const server=createAppServer();
beforeAll(async()=>{
  dir=await mkdtemp(join(tmpdir(),"cg025-"));
  file=join(dir,"board.epcb2");
  await writeFile(file,pcb);
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const addr=server.address();
  if (!addr || typeof addr==="string") throw Error();
  url="http://127.0.0.1:"+addr.port;
});
afterEach(()=>vi.restoreAllMocks());
afterAll(async()=>{server.close();await rm(dir,{recursive:true,force:true});});

it("先转义所有原文，代码、表格、列表与标题均不能注入属性或标签",()=>{
  const attack='<img src=x onerror="alert(1)"> & </code><script>';
  const html=renderMarkdown(["# "+attack,"## 结论","### **检查**","- "+attack,"1. `"+attack+"`",
    "|A|B|","|---|:---:|","|"+attack+"|**好**|","```"+attack,attack+"**原样**","```","a","b"].join("\n"));
  expect(html).not.toMatch(/<(?:img|script)|<code\s/);
  expect(html.match(/&lt;img/g)).toHaveLength(5);
  for(const s of ["&quot;","&amp;","<h1>","<h2>","<h3><strong>","<ul>","<ol>","<code>","<th>A</th>","<td><strong>好","**原样**</code></pre>","<p>a<br>b</p>"])
    expect(html).toContain(s);
});
it("对话传入实际板框、器件焊盘与独立安装孔，禁止 ASCII 框图和索要截图",async()=>{
  const ask=vi.spyOn(codex,"askCodex").mockResolvedValue({mode:"gpt",text:"ok",model:"test"});
  await studioChat({projectDir:file,text:"哪些焊盘没连？"},false,new AbortController().signal,()=>{});
  const prompt=ask.mock.calls[0]![0];
  expect(prompt).toMatch(/严禁输出 ASCII.*框图.*严禁向用户索要.*PCB 截图/);
  expect(prompt).toContain("project.hasRealLayout = true");
  const project=JSON.parse(prompt.split("\n").find(s=>s.startsWith('{"order":'))!).project;
  expect(project).toMatchObject({hasRealLayout:true,estimatedBoardMm:{width:50.8,height:25.4}});
  expect(project.unconnectedPads).toContainEqual(expect.objectContaining({designator:"R2",padNumber:"4"}));
  expect(project.unconnectedPads).toContainEqual({kind:"安装孔",padElementId:"h"});
});
it("七种阻焊的两面铜色有区分，绿油底铜保持青绿色",()=>{
  const colors=pcbOrderSchema.find(f=>f.key==="solderMaskColor")!.choices!;
  expect(colors).toHaveLength(7);
  for(const c of colors) {
    const [, ,top,bottom]=c.palette!;
    const rgb=(s:string)=>s.match(/[\da-f]{2}/gi)!.map(h=>parseInt(h,16));
    const b=rgb(bottom!);
    expect(Math.hypot(...rgb(top!).map((n,i)=>n-b[i]!))).toBeGreaterThan(50);
    if(c.value==="green") expect(b[1]).toBeGreaterThan(100);
  }
});
it("保留真实封装丝印，仅对无轮廓的多焊盘器件推算位置，不补铜或引脚",async()=>{
  const b=await inspectProject(file);
  expect(b.footprintSilk.f).toMatchObject([{layerId:48,d:"M0 -50h100v50h-100Z"},
    {layerId:3,closed:true,d:"M0 0L100 0L100 -50L0 0Z"}]);
  expect(b.positionBoxes).toEqual([expect.objectContaining({componentId:"R2",left:-25,right:145,count:2})]);
  expect(b.pads).toHaveLength(5);
  expect(b.pours).toEqual([]);
});
it("仅接受真实铜层闭合 POUR，保留内孔，忽略非法路径与禁布区",async()=>{
  const f=join(dir,"pour.epcb2"), path=[["R",0,100,100,100,0,0],["CIRCLE",20,20,10,0]];
  await writeFile(f,pcb+record("POUR","top",{layerId:1,path,netName:"GND"})+
    record("POUR","bottom",{layerId:2,path:[0,0,"L",10,0,10,10,0,0]})+
    record("POUR","bad",{layerId:2,path:[...path,[0,1,"L",2,'"><script>']]})+
    record("POUR","other",{layerId:3,path})+record("REGION","region",{layerId:1,path}));
  const b=await inspectProject(f);
  expect(b.pours.map(p=>p.layerId)).toEqual([1,2]);
  expect(b.pours[0]!.d.match(/M/g)).toHaveLength(2);
});

const post=(projectDir:string,pcbUuid="p")=>fetch(url+"/api/project/render-eda",{method:"POST",
  headers:{"Content-Type":"application/json"},body:JSON.stringify({projectDir,pcbUuid})});
it("渲染拒绝只读单文档和非法标识，不启动 CLI",async()=>{
  const open=vi.spyOn(cli,"openProject").mockRejectedValue(Error());
  expect((await post(file)).status).toBe(400);
  await writeFile(join(dir,"sample.eprj3"),'{"format":"folder","name":"test"}');
  expect((await post(dir,'";throw 1')).status).toBe(400);
  expect(open).not.toHaveBeenCalled();
});
it("拒绝在可见窗口执行渲染或关闭该窗口",async()=>{
  await writeFile(join(dir,"sample.eprj3"),'{"format":"folder","name":"test"}');
  const open=vi.spyOn(cli,"openProject").mockResolvedValue({ok:true,value:{sessionId:"visible"}});
  vi.spyOn(cli,"listSessions").mockImplementation(async()=>({ok:true,value:[{headless:false,origin:"cli",status:"alive",
    sessionId:"visible",path:open.mock.calls[0]![0]}]}));
  const invoke=vi.spyOn(cli,"invokeCode").mockRejectedValue(Error());
  const close=vi.spyOn(cli,"closeSession").mockRejectedValue(Error());
  expect((await post(dir)).ok).toBe(false);
  expect(invoke).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  await expect(access(open.mock.calls[0]![0])).rejects.toThrow();
});
it("官方截图无效时拒绝返回图片，销毁独立副本会话并清理目录",async()=>{
  await writeFile(join(dir,"sample.eprj3"),'{"format":"folder","name":"test"}');
  const open=vi.spyOn(cli,"openProject").mockResolvedValue({ok:true,value:{headless:true,sessionId:"owned"}});
  vi.spyOn(cli,"listSessions").mockImplementation(async()=>({ok:true,value:[{headless:true,origin:"cli",status:"alive",
    sessionId:"owned",path:open.mock.calls[0]![0]}]}));
  const invoke=vi.spyOn(cli,"invokeCode").mockResolvedValue({ok:true,value:"not-a-png"});
  const close=vi.spyOn(cli,"closeSession").mockResolvedValue({ok:true,value:{}});
  const response=await post(dir);
  expect(response.ok).toBe(false);
  expect((await response.json()).error).toContain("PNG");
  const [index,opts]=open.mock.calls[0]!;
  expect(opts).toEqual({headless:true});
  expect(index).not.toContain(dir);
  expect(invoke.mock.calls[0]![1]).toContain("getCurrentRenderedAreaImage(preview)");
  expect(close).toHaveBeenCalledWith("owned",{destroy:true});
  await expect(access(index)).rejects.toThrow();
  await access(file);
});
