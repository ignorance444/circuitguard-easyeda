import { afterEach, expect, it, vi } from "vitest";
import { once } from "node:events";
import { runInNewContext } from "node:vm";
import * as cli from "../src/cli/lcedaCli.ts";
import * as compat from "../src/cli/cliCompat.ts";
import { detectChipQueries, formatLibraryReport, lookupDevicesViaCli } from "../src/cli/libraryLookup.ts";
import { studioChat } from "../src/agent/studioChat.ts";
import * as codex from "../src/agent/codexBridge.ts";
import * as kit from "../src/toolkit/eprj3Toolkit.ts";
import { createAppServer } from "../src/server/appServer.ts";
import { renderMarkdown } from "../public/markdown.js";
import { progressSummary } from "../public/studioStatus.js";

afterEach(()=>{ vi.restoreAllMocks(); vi.useRealTimers(); });
it("保留完整型号，按出现顺序去重并限制三个词",()=>{
  expect(detectChipQueries("esp32-s3-wroom-1、ESP32-S3-WROOM-1 / esp32-wroom-32e 或 stm32f103c8t6 和 RP2040"))
    .toEqual(["ESP32-S3-WROOM-1","ESP32-WROOM-32E","STM32F103C8T6"]);
  expect(detectChipQueries("RP2040 c8734，C8734 和 ESP32s3")).toEqual(["RP2040","C8734","ESP32-S3"]);
  expect(detectChipQueries("画esp32最小系统板，STM32 C123 ABC12345")).toEqual(["ESP32","STM32"]);
});

const url = "https://item.szlcsc.com/datasheet/ESP32-WROOM-32E/3370750.html";
const ok = <T>(value:T)=>({ok:true as const,value});
let version = 0;
function mockCli() {
  const probe = vi.spyOn(compat,"probeCliCapabilities").mockResolvedValue({
    connected:true,status:"ok",version:String(++version),
  } as compat.CliCapabilities);
  const open = vi.spyOn(cli,"openBareHeadless").mockResolvedValue(ok({sessionId:"own",headless:true}));
  const close = vi.spyOn(cli,"closeSession").mockResolvedValue(ok({sessionId:"own",status:"closed"}));
  const summary = {uuid:"device",symbol:{uuid:"sym",displayTitle:"ESP32-WROOM-32E-N4"},
    footprint:{uuid:"fp",displayTitle:"WIFI-SMD_ESP32-WROOM-32E-A"}};
  const association = {symbol:{uuid:"sym",libraryUuid:"sym-lib"},footprint:{uuid:"fp",libraryUuid:"fp-lib"}};
  const eda = {
    lib_LibrariesList:{getSystemLibraryUuid:vi.fn(async()=>"runtime")},
    lib_Device:{
      batchSearchDevices:vi.fn(async({queries})=>queries.map(({wd}:{wd:string})=>({wd,total:14,devices:[summary]}))),
      getByLcscIds:vi.fn(async()=>summary),
      get:vi.fn(async()=>({name:"ESP32-WROOM-32E",association,property:{supplierId:"C2973652",
        manufacturer:"test\u0001\u{1F600}",otherProperty:{Datasheet:url,"CPU Core":"test","3D Model":"model"}}})),
    },
    lib_Symbol:{getGeometry:vi.fn(async()=>({pins:[{pinNumber:"39",pinName:"GND",x:-60,y:85,length:10,direction:"Undefined"}]}))},
    lib_Footprint:{getGeometry:vi.fn(async()=>({pads:[{padNumber:"39",x:-3.93},{padNumber:"39",x:5}]}))},
  };
  // 在隔离上下文执行实际发给 invoke 的代码，断言 API 参数和原始单位。
  const invoke=vi.spyOn(cli,"invokeCode").mockImplementation(async(sid,code)=>{
    expect(sid).toBe("own");
    return ok(await runInNewContext("(async()=>{"+code+"})()",{eda}));
  });
  return {probe,open,close,invoke,eda,summary,association};
}

it("系统库、关键词、精确编号、关联库几何与销毁",async()=>{
  const {eda,close}=mockCli();
  const result=await lookupDevicesViaCli(["ESP32-WROOM-32E","C2973652"],{limit:8});
  expect(result.items).toHaveLength(1);
  expect(result.groups).toHaveLength(2);
  expect(eda.lib_LibrariesList.getSystemLibraryUuid).toHaveBeenCalledOnce();
  expect(eda.lib_Device.batchSearchDevices).toHaveBeenCalledWith({queries:[{wd:"ESP32-WROOM-32E",limit:5}]});
  expect(eda.lib_Device.getByLcscIds).toHaveBeenCalledWith("C2973652","runtime",false);
  expect(eda.lib_Device.get).toHaveBeenCalledWith("device","runtime");
  expect(eda.lib_Symbol.getGeometry).toHaveBeenCalledWith("sym","sym-lib");
  expect(eda.lib_Footprint.getGeometry).toHaveBeenCalledWith("fp","fp-lib");
  expect(result.items[0]).toMatchObject({total:14,manufacturer:"test",has3DModel:true,pinCount:1,padCount:2,
    uniquePadNumbers:1,undefinedDirectionPinCount:1,unmappedPinNumbers:[],
    symbol:{unit:"10mil",pins:[{x:-60,length:10}]},footprint:{unit:"mil",pads:[{padNumber:"39",x:-3.93},{padNumber:"39",x:5}]}});
  expect(close).toHaveBeenCalledExactlyOnceWith("own",{destroy:true});
});

it("缺手册和非法链接不能借用其他候选的资料，保留原排名",async()=>{
  const {eda,summary}=mockCli();
  eda.lib_Device.batchSearchDevices.mockResolvedValue([{wd:"ESP32",total:4,devices:[summary,summary,summary,summary]}]);
  const dev=await eda.lib_Device.get();
  for (const Datasheet of ["", "javascript:alert(1)",url])
    eda.lib_Device.get.mockResolvedValueOnce({...dev,property:{...dev.property,supplierId:Datasheet===url?"C2973652":Datasheet?"C1001":"C1002",
      otherProperty:{...dev.property.otherProperty,Datasheet}}});
  const result=await lookupDevicesViaCli(["ESP32"]);
  expect(result.items.map(d=>[d.rank,d.datasheetUrl,d.datasheetMissing])).toEqual([[3,url,false],[1,"",true],[2,"",true]]);
  expect(formatLibraryReport(result)).toMatch(/数据手册未提供[\s\S]*direction: Undefined/);
});
it("未知关联库不借用器件库 UUID，无命中保留检索词",async()=>{
  const {association,eda}=mockCli();
  association.footprint.libraryUuid="";
  const result=await lookupDevicesViaCli(["C2973652"]);
  expect(eda.lib_Device.batchSearchDevices).not.toHaveBeenCalled();
  expect(eda.lib_Footprint.getGeometry).not.toHaveBeenCalled();
  expect(result.items[0]?.padCount).toBeNull();
  eda.lib_Device.batchSearchDevices.mockResolvedValue([]);
  expect(formatLibraryReport(await lookupDevicesViaCli(["STM32"]))).toContain("命中 0 条");
});
it("缓存按版本、归一化词和数量区分，十分钟过期并支持强制刷新",async()=>{
  vi.useFakeTimers();
  const {open,probe}=mockCli();
  await lookupDevicesViaCli([" esp32 "]);
  await lookupDevicesViaCli(["ESP32"]);
  expect(open).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(600001);
  await lookupDevicesViaCli(["ESP32"]);
  await lookupDevicesViaCli(["ESP32"],{forceRefresh:true});
  await lookupDevicesViaCli(["ESP32"],{limit:1});
  probe.mockResolvedValue({connected:true,status:"ok",version:"new"} as compat.CliCapabilities);
  await lookupDevicesViaCli(["ESP32"]);
  expect(open).toHaveBeenCalledTimes(5);
});
it("离线不打开会话，可见会话不调用也不关闭",async()=>{
  const {probe,open,close,invoke}=mockCli();
  probe.mockResolvedValueOnce({connected:false,status:"degraded",hint:"未连接"} as compat.CliCapabilities);
  expect(await lookupDevicesViaCli(["ESP32"])).toMatchObject({status:"offline",reason:"未连接",items:[]});
  expect(open).not.toHaveBeenCalled();
  open.mockResolvedValue(ok({sessionId:"visible",headless:false}));
  expect((await lookupDevicesViaCli(["ESP32"])).status).toBe("offline");
  expect(invoke).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
});
it.each(["UNSUPPORTED","TIMEOUT","取消","异常"])("%s 仍销毁本次会话",async reason=>{
  const {invoke,close}=mockCli();
  const controller=new AbortController();
  invoke.mockImplementation(async(_sid,_code,_timeout,signal)=>{
    if (reason==="取消") controller.abort();
    signal?.throwIfAborted();
    throw Error(reason);
  });
  const result=await lookupDevicesViaCli(["ESP32"],{signal:controller.signal});
  expect(result).toMatchObject({status:"offline",items:[]});
  expect(result.reason).toContain(reason==="UNSUPPORTED"?"全离线不支持":reason==="TIMEOUT"?"超时":reason);
  expect(close).toHaveBeenCalledExactlyOnceWith("own",{destroy:true});
});

it("ESP32 直出和制作请求先推荐，咨询将摘要交给模型，关闭 CLI 时不查库",async()=>{
  mockCli();
  const lookup=vi.fn(lookupDevicesViaCli);
  const ask=vi.spyOn(codex,"askCodex").mockResolvedValue({mode:"gpt",model:"test",text:"请核对具体变体。"});
  const build=vi.spyOn(kit,"buildProject");
  const progress=vi.fn();
  const run=(direct:boolean,mode="gpt")=>studioChat({text:"来吧，帮我做一个esp32最小系统板",direct,mode},
    direct,new AbortController().signal,progress,undefined,undefined,undefined,lookup);
  const result=await run(true);
  expect(progress).toHaveBeenCalledWith("正在通过嘉立创 CLI 检索真实器件库");
  expect(result).toMatchObject({mode:"clarification",repairs:0,retained:[]});
  expect(progressSummary("project/build-from-wish",result)).toBe("需要补充或改方案");
  expect(ask).not.toHaveBeenCalled();
  expect(build).not.toHaveBeenCalled();
  const chat=await run(false);
  for (const response of [result,chat]) {
    for (const part of ["C2973652","WIFI-SMD_ESP32-WROOM-32E-A","1 个引脚","2 个焊盘",url,"Undefined"])
      expect(response.libraryReport).toContain(part);
    expect(response.answer).not.toContain("当前没有经过核验的芯片引脚与封装库");
  }
  expect(ask).not.toHaveBeenCalled();
  await studioChat({text:"对比 ESP32 的参数"},false,new AbortController().signal,progress,undefined,undefined,undefined,lookup);
  const prompt=ask.mock.calls[0]![0];
  for (const part of ["C2973652","CPU Core","GND","undefinedDirectionPinCount",url,'"voltage":3.3',"PDF","射频"])
    expect(prompt).toContain(part);
  expect(prompt).not.toContain("padNumber");
  expect((await run(true,"offline")).answer).toContain("离线规则");
  expect(lookup).toHaveBeenCalledTimes(3);
});
it("HTTP 参数校验、文本提取和精确查询",async()=>{
  const {open,invoke}=mockCli();
  const server=createAppServer().listen(0,"127.0.0.1");
  try {
    await once(server,"listening");
    const addr=server.address();
    if (!addr || typeof addr==="string") throw Error();
    const post=(data:unknown)=>fetch("http://127.0.0.1:"+addr.port+"/api/cli/library-lookup",{
      method:"POST",body:JSON.stringify(data),headers:{"Content-Type":"application/json"}});
    for (const data of [{},{queries:[]},{queries:[3]},{queries:[" "]},{queries:["a","b","c","d"]},{queries:["a".repeat(81)]},
      {text:"ESP32".repeat(201)},{text:"无型号"},...[0,6,1.5,"2"].map(limit=>({text:"ESP32",limit}))])
      expect((await post(data)).status).toBe(400);
    expect(open).not.toHaveBeenCalled();
    for (const data of [{text:"对比 ESP32",limit:1},{queries:["C2973652"]}]) {
      const response=await post(data);
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({status:"ok",items:[{supplierId:"C2973652"}]});
    }
    expect(invoke.mock.calls[0]![3]).toBeInstanceOf(AbortSignal);
  } finally {server.close();await server.waitForCheck();}
});
it("手册链接先转义，仅放行 HTTP(S)",()=>{
  const html=renderMarkdown("[手册]("+url+") [站点](http://example.org/?x=1&y=2) [脚本](javascript:alert(1)) [本地](file:///x)");
  expect(html).toContain('href="'+url+'" target="_blank" rel="noopener noreferrer"');
  expect(html).toContain('href="http://example.org/?x=1&amp;y=2"');
  expect(html.match(/<a /g)).toHaveLength(2);
});
