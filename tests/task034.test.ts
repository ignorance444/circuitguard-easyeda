import { afterEach, expect, it, vi } from "vitest";
import { runInNewContext } from "node:vm";
import * as cli from "../src/cli/lcedaCli.ts";
import * as compat from "../src/cli/cliCompat.ts";
import { detectChipQueries, lookupDevicesViaCli } from "../src/cli/libraryLookup.ts";
import { coreChip } from "../src/wish/wishParser.ts";
import { studioChat } from "../src/agent/studioChat.ts";
import fixture from "./fixtures/task033-C3013945.json";

const text = "做一块esp32最小系统板";
const empty = new Error("Failed to execute 'json' on 'Response': Unexpected end of JSON input");
const ok = <T>(value:T)=>({ok:true as const,value});
const lookup = (words=["ESP32"],signal?:AbortSignal)=>lookupDevicesViaCli(words,{forceRefresh:true,signal});
afterEach(()=>vi.restoreAllMocks());

function setup() {
  vi.spyOn(compat,"probeCliCapabilities").mockResolvedValue({connected:true,status:"ok",version:"034"} as compat.CliCapabilities);
  let id=0;
  const open=vi.spyOn(cli,"openBareHeadless").mockImplementation(async()=>ok({sessionId:"own"+(++id),headless:true}));
  const close=vi.spyOn(cli,"closeSession").mockImplementation(async sessionId=>ok({sessionId,status:"closed"}));
  const d=fixture.metadata;
  const hit={uuid:d.uuid};
  const dev={property:{supplierId:d.supplierId,manufacturerId:d.manufacturerId,otherProperty:{Datasheet:d.datasheetUrl}},
    association:{symbol:{uuid:d.symbolUuid,libraryUuid:d.symbolLibraryUuid,displayTitle:d.symbolTitle},
      footprint:{uuid:d.footprintUuid,libraryUuid:d.footprintLibraryUuid,displayTitle:d.footprintTitle}}};
  const eda={
    lib_LibrariesList:{getSystemLibraryUuid:vi.fn(async()=>d.libraryUuid)},
    lib_Device:{
      batchSearchDevices:vi.fn(async({queries})=>queries.map(({wd}:{wd:string})=>({wd,total:1,devices:[hit]}))),
      getByLcscIds:vi.fn(async()=>hit),
      get:vi.fn(async()=>dev),
    },
    lib_Symbol:{getGeometry:vi.fn(async()=>({pins:fixture.pins.map(([pinNumber,pinName,direction])=>({pinNumber,pinName,direction}))}))},
    lib_Footprint:{getGeometry:vi.fn(async()=>({pads:fixture.pads.map(([padNumber])=>({padNumber}))}))},
  };
  const waits:number[]=[];
  const invoke=vi.spyOn(cli,"invokeCode").mockImplementation(async(_sid,code)=>ok(
    await runInNewContext("(async()=>{"+code+"})()",{eda,setTimeout:(fn:()=>void,ms:number)=>{waits.push(ms);fn();}})));
  return {open,close,invoke,eda,api:eda.lib_Device,hit,waits};
}

it("原句通过聊天链路检索，首次会话失败后重建，库接口空响应后恢复",async()=>{
  expect(detectChipQueries(text)).toEqual(["ESP32"]);
  expect(coreChip(text)).toBe("ESP32");
  const {invoke,close,api,eda,waits}=setup();
  invoke.mockRejectedValueOnce(empty);
  eda.lib_LibrariesList.getSystemLibraryUuid.mockResolvedValueOnce(undefined).mockRejectedValueOnce(empty);
  api.batchSearchDevices.mockRejectedValueOnce(empty);
  eda.lib_Symbol.getGeometry.mockRejectedValueOnce(empty);
  eda.lib_Footprint.getGeometry.mockRejectedValueOnce(Error("Failed to fetch"));
  const result=await studioChat({text},false,new AbortController().signal,vi.fn());
  expect(result.answer).toMatch(/^推荐 \*\*C3013945/);
  expect(result.libraryReport).toContain(fixture.pads.length+" 个焊盘");
  expect(api.batchSearchDevices.mock.calls[0]![0].queries.map(q=>q.wd)).toEqual(["ESP32","ESP32-WROOM-32E","ESP32-S3-WROOM-1U-N16R2"]);
  expect(waits).toEqual([350,800,350,350,350]);
  expect(close.mock.calls).toEqual([["own1",{destroy:true}],["own2",{destroy:true}]]);
});

it("单条详情持续失败，保留后续候选及原排名",async()=>{
  const {api,hit,close}=setup();
  api.batchSearchDevices.mockResolvedValue([{wd:"ESP32",total:2,devices:[{uuid:"bad"},hit]}]);
  for (let i=0;i<3;i++) api.get.mockRejectedValueOnce(empty);
  expect(await lookup()).toMatchObject({status:"ok",skippedCount:1,items:[{rank:2,supplierId:"C3013945"}]});
  expect(api.get).toHaveBeenCalledTimes(4);
  expect(close).toHaveBeenCalledExactlyOnceWith("own1",{destroy:true});
});

it("精确编号重试后命中，符号失败只留下未核验字段",async()=>{
  const {api,eda}=setup();
  api.getByLcscIds.mockRejectedValueOnce(Error("network error"));
  eda.lib_Symbol.getGeometry.mockRejectedValue(empty);
  expect(await lookup(["C3013945"])).toMatchObject({status:"ok",partialErrors:1,
    items:[{supplierId:"C3013945",pinCount:null,padCount:fixture.pads.length}]});
  expect(eda.lib_Symbol.getGeometry).toHaveBeenCalledTimes(3);
});

it("批量失败逐词只补救一次，保留成功组，正常零命中不报离线",async()=>{
  const {api}=setup();
  for (let i=0;i<4;i++) api.batchSearchDevices.mockRejectedValueOnce(empty);
  expect(await lookup(["STM32","ESP32"])).toMatchObject({status:"ok",partialErrors:1,items:[{query:"ESP32"}]});
  expect(api.batchSearchDevices).toHaveBeenCalledTimes(5);
  api.batchSearchDevices.mockResolvedValue([]);
  expect(await lookup()).toMatchObject({status:"ok",items:[]});
});

it.each([false,true])("渲染器命令空间未就绪只重建一次，持续失败=%s",async persistent=>{
  const {invoke,open,close}=setup();
  const error=Error("command space not ready in render after 20000ms (reason=command-space-missing)");
  invoke.mockRejectedValueOnce(error);
  if (persistent) invoke.mockRejectedValueOnce(error);
  const result=await lookup();
  expect(close.mock.calls).toEqual([["own1",{destroy:true}],["own2",{destroy:true}]]);
  expect(close.mock.invocationCallOrder[0]).toBeLessThan(open.mock.invocationCallOrder[1]!);
  if (persistent) expect(result).toMatchObject({status:"offline",reason:expect.stringMatching(/命令空间.*重试/)});
  else expect(result).toMatchObject({status:"ok",items:[{supplierId:"C3013945"}]});
});

it("空响应耗尽只显示中文，两次会话均销毁",async()=>{
  const {api,close}=setup();
  api.get.mockRejectedValue(empty);
  const result=await lookup();
  expect(result.status).toBe("offline");
  expect(result.reason).toBe("嘉立创器件库服务暂时返回空响应，已自动重试仍未成功。请稍后再试，或直接指定具体 C 编号。");
  expect(api.get).toHaveBeenCalledTimes(6);
  expect(close.mock.calls).toEqual([["own1",{destroy:true}],["own2",{destroy:true}]]);
});

it.each(["UNSUPPORTED","全离线","缺少必传参数 libraryUuid"])("%s 不退避、不拆词重试",async message=>{
  const {api,close,waits}=setup();
  api.batchSearchDevices.mockRejectedValue(Error(message));
  expect(await lookup(["ESP32","STM32"])).toMatchObject({status:"offline",items:[]});
  expect(api.batchSearchDevices).toHaveBeenCalledOnce();
  expect(waits).toEqual([]);
  expect(close).toHaveBeenCalledExactlyOnceWith("own1",{destroy:true});
});

it("取消与销毁失败都阻止重开会话",async()=>{
  const {invoke,close,open}=setup();
  const controller=new AbortController();
  invoke.mockImplementationOnce(async()=>{controller.abort();throw empty;}).mockRejectedValue(empty);
  expect((await lookup(["ESP32"],controller.signal)).reason).toContain("取消");
  close.mockRejectedValueOnce(empty);
  expect((await lookup()).reason).toContain("销毁");
  expect(open).toHaveBeenCalledTimes(2);
  expect(close.mock.calls).toEqual([["own1",{destroy:true}],["own2",{destroy:true}]]);
});
