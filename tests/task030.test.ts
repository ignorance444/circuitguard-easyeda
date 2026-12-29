import {afterEach,expect,it,vi} from "vitest";
import {once} from "node:events";
import {mkdir,mkdtemp,readFile,readdir,rm,symlink} from "node:fs/promises";
import {join,parse,resolve} from "node:path";
import {runInNewContext} from "node:vm";
import {chatHistory} from "../public/chatHistory.js";
import {progressSummary} from "../public/studioStatus.js";
import {studioChat} from "../src/agent/studioChat.ts";
import * as codex from "../src/agent/codexBridge.ts";
import * as kit from "../src/toolkit/eprj3Toolkit.ts";
import * as cli from "../src/cli/cliCompat.ts";
import {createAppServer} from "../src/server/appServer.ts";

afterEach(()=>vi.restoreAllMocks());
const signal = new AbortController().signal;
const request = {text:"画一块 LED 板",direct:true};
const reply = (text:string)=>({mode:"gpt" as const,model:"test",text});
const explanation = "尚未核验芯片引脚和封装。\n\n可以先做核心板排母底板，或先画 3.3 V 指示灯子板。";

it.each([explanation,"```text\n"+explanation+"\n```",JSON.stringify({reason:explanation})])("模型解释原样显示，零次修正 %s",async raw=>{
  const ask=vi.spyOn(codex,"askCodex").mockResolvedValue(reply(raw));
  const parse=vi.spyOn(kit,"parseDesign");
  const result=await studioChat(request,true,signal,vi.fn());
  expect(result).toMatchObject({answer:explanation,mode:"clarification"});
  expect(progressSummary("project/build-from-wish",result)).toBe("需要补充或改方案");
  expect(ask).toHaveBeenCalledOnce();
  expect(parse).not.toHaveBeenCalled();
});
it.each(["esp32","ESP32-S3","esp32s3","stm32","rp2040"])("%s 默认 3.3 V，不生成未经核验的引脚",async chip=>{
  const ask=vi.spyOn(codex,"askCodex");
  const build=vi.spyOn(kit,"buildProject");
  const data={text:"来吧，帮我做一个"+chip+"最小系统板",direct:true};
  const result=await studioChat(data,true,signal,vi.fn(),undefined,undefined,undefined,
    async()=>({status:"offline",reason:"未连接",items:[],queriedAt:new Date().toISOString()}));
  expect(result).toMatchObject({mode:"clarification",answer:expect.stringMatching(/未连接[\s\S]*3\.3 V[\s\S]*排母底板/)});
  expect(ask).not.toHaveBeenCalled();
  expect(build).not.toHaveBeenCalled();
});
it.each(['{"parts":','```json\n{"name":\n```',"[]"])("设计 JSON 损坏或结构错误最多修正两轮 %s",async raw=>{
  const ask=vi.spyOn(codex,"askCodex").mockResolvedValue(reply(raw));
  await expect(studioChat(request,true,signal,vi.fn())).rejects.toThrow("自动修正 2 轮");
  expect(ask).toHaveBeenCalledTimes(3);
  expect(ask.mock.calls[2]![0]).toContain('"problem"');
});

const led=JSON.stringify({
  name:"LED_Test",board:{width:2756,height:1772,layers:2},
  parts:[
    {id:"J1",value:"POWER_5V",symbol:{name:"Power_Header",designator:"J",pins:["1:5V","2:GND"]},
      footprint:{name:"HDR_2",designator:"J",pads:[[1,-50,0,70,70,40],[2,50,0,70,70,40]],outline:[-100,-50,100,50]},pins:{1:"VCC_5V",2:"GND"}},
    {id:"R1",value:"330R",symbol:"RES",footprint:{name:"R0805",designator:"R",pads:[[1,-38,0,40,50,0],[2,38,0,40,50,0]],
      outline:[-65,-35,65,35]},pins:{1:"VCC_5V",2:"LED_A"}},
    {id:"D1",value:"LED_RED",symbol:{name:"LED_RED",designator:"D",pins:["1:K","2:A"]},
      footprint:{name:"LED_D5",designator:"D",pads:[[1,50,0,68,68,36],[2,-50,0,68,68,36]],outline:[-115,-115,115,115]},pins:{1:"GND",2:"LED_A"}},
  ],
  sch:{place:{J1:[200,100,0],R1:[140,200,0],D1:[260,200,0]},wires:[
    {net:"VCC_5V",points:[[180,100],[120,100],[120,200]]},{net:"LED_A",points:[[160,200],[160,260],[280,260],[280,200]]},
    {net:"GND",points:[[220,100],[240,100],[240,200]]}]},
  pcb:{place:{J1:[1378,1550,0],R1:[1050,886,0],D1:[1578,886,0]},tracks:[
    {net:"VCC_5V",layer:1,width:24,points:[[1328,1550],[1328,1400],[1012,1084],[1012,886]]},
    {net:"LED_A",layer:1,width:20,points:[[1088,886],[1528,886]]},
    {net:"GND",layer:2,width:30,points:[[1428,1550],[1428,1400],[1628,1200],[1628,886]]}]},
});
it("DRC 报错反馈给模型，修正中途改为说明就立即停止",async()=>{
  const ask=vi.spyOn(codex,"askCodex").mockResolvedValueOnce(reply(led)).mockResolvedValueOnce(reply(led)).mockResolvedValue(reply(explanation));
  vi.spyOn(kit,"buildProject").mockResolvedValue({projectDir:"test/project",file:"design.json",log:""});
  vi.spyOn(kit,"runNetlistAudit").mockResolvedValue({ok:true});
  vi.spyOn(kit,"runLocalErc").mockResolvedValue({errors:[],warnings:[]});
  vi.spyOn(kit,"runPadCheck").mockResolvedValue({errors:[],warnings:[]});
  vi.spyOn(kit,"runLocalDrc").mockResolvedValue({mode:"routed",errors:1,findings:[{level:"error",msg:"间距不足"}]});
  expect(await studioChat(request,true,signal,vi.fn())).toMatchObject({answer:explanation,retained:["test/project"]});
  expect(ask).toHaveBeenCalledTimes(3);
  expect(ask.mock.calls[2]![0]).toContain("DRC 1 处错误 间距不足");
});

it("outputRoot 拒绝相对路径、根目录、受保护目录、链接和穿过链接的子目录",async()=>{
  const root=await mkdtemp(resolve(".task030-path-"));
  const ask=vi.spyOn(codex,"askCodex");
  try {
    const link=join(root,"shortcut"), target=join(root,"target");
    await mkdir(join(target,"sub"),{recursive:true});
    await symlink(target,link,"junction");
    for (const outputRoot of ["relative",null,parse(root).root,resolve("../LaserTimer-555-V1"),resolve("../video-shoot/sub"),link,join(link,"sub")])
      await expect(studioChat({...request,outputRoot},true,signal,vi.fn())).rejects.toThrow(/保存|根目录/);
    expect(ask).not.toHaveBeenCalled();
  } finally { await rm(root,{recursive:true,force:true}); }
});
it("建板 SSE 在指定目录真实写入 eprj3 并通过本地核验",async()=>{
  const outputRoot=await mkdtemp(resolve(".task030 自选-"));
  const ask=vi.spyOn(codex,"askCodex").mockResolvedValue(reply(led));
  vi.spyOn(cli,"probeCliCapabilities").mockResolvedValue({connected:false} as cli.CliCapabilities);
  const server=createAppServer().listen(0,"127.0.0.1");
  try {
    await once(server,"listening");
    const addr=server.address();
    if (!addr || typeof addr==="string") throw Error();
    const response=await fetch("http://127.0.0.1:"+addr.port+"/api/project/build-from-wish",{
      method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({...request,outputRoot})});
    const sse=await response.text();
    expect(sse).not.toContain("event: error");
    const result=JSON.parse(sse.split("event: result\ndata: ")[1]!);
    expect(result.projectDir.startsWith(join(outputRoot,"电源指示","电源指示_v1_"))).toBe(true);
    expect(result.projectDir.slice(outputRoot.length)).toMatch(/^[\\/]电源指示[\\/]电源指示_v1_\d{8}-\d{4}[\\/]project$/);
    expect((await readdir(result.projectDir)).some(name=>name.endsWith(".eprj3"))).toBe(true);
    expect(result.audit.ok).toBe(true);
    expect(ask).toHaveBeenCalledOnce();
  } finally { server.close(); await rm(outputRoot,{recursive:true,force:true}); }
},30000);

it.each(["","下一句"])("已上屏的消息发送失败后不回填，也不覆盖新草稿 %s",async draft=>{
  const js=await readFile("public/app.js","utf8");
  const prompt={value:"问题"}, say=vi.fn(), failure=vi.fn();
  const send=runInNewContext("("+js.slice(js.indexOf("async function send()"),js.indexOf("const projectName ="))+")",{
    prompt,say,failure,epoch:0,sending:false,restoringChat:false,stopSpeech:vi.fn(),input:vi.fn(),localMode:()=>"gpt",board:null,direct:{checked:false},
    plan:async()=>{expect(prompt.value).toBe("");prompt.value=draft;throw Error("断开");},
  });
  await send();
  expect(say).toHaveBeenCalledWith("问题",true);
  expect(failure.mock.calls[0]![0].message).toBe("断开");
  expect(prompt.value).toBe(draft);
});
it("新建、重启、恢复消息和工艺、删除单条、最多 40 条并隐藏凭据",()=>{
  const chats=chatHistory([]);
  chats.append("做个灯 api_key=private123",true);
  chats.append("回复 bearer private456",false,true);
  chats.update({layers:2},"密码：private789","demo/project");
  const first=chats.current.id;
  chats.select();
  chats.append("新对话",true);
  const saved=JSON.stringify(chats.entries);
  expect(saved).not.toContain("private");
  const restored=chatHistory(JSON.parse(saved));
  expect(restored.select(first)).toMatchObject({projectDir:"demo/project",order:{layers:2},time:expect.any(Number),
    title:"做个灯 [已隐藏]",messages:[{user:true,text:"做个灯 [已隐藏]"},{user:false,text:"回复 [已隐藏]"}]});
  restored.remove(first);
  expect(restored.select(first)).toBeUndefined();
  expect(restored.entries.map(c=>c.title)).toEqual(["新对话"]);
  for(let i=0;i<41;i++) { restored.select(); restored.append(String(i),true); }
  expect(restored.entries).toHaveLength(40);
  expect(restored.entries.at(-1).title).toBe("1");
});
