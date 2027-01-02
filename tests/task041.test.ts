import {afterEach,expect,it,vi} from "vitest";
import {mkdtemp,rm} from "node:fs/promises";
import {resolve} from "node:path";
import * as cli from "../src/cli/cliCompat.ts";
import * as checks from "../src/cli/drcRunner.ts";
import fixture from "./fixtures/task035-C2973652.json";
import * as web from "../src/agent/webFetcher.ts";
import * as bridge from "../src/agent/codexBridge.ts";
import {runHardwareHarness} from "../src/agent/agentHarness.ts";
import {studioChat} from "../src/agent/studioChat.ts";
import type {LibraryDevice} from "../src/cli/libraryLookup.ts";

const url="https://wiki.lckfb.com/zh-hans/fdb/introduction.html";
const text=url+"帮我实现这块板子";
const model="test";
const reply=(v:unknown)=>({mode:"gpt" as const,model,effort:"high" as const,elapsedMs:10,
  usage:{input_tokens:10},text:typeof v==="string"?v:JSON.stringify(v)});
const call=(name:string,args:unknown={})=>({name,args});
const batch=(...calls:unknown[])=>reply({action:"tool_calls",calls});
const fetchCall=call("fetch_url",{url});
const calc=call("calc_pcb",{kind:"traceWidth",params:{current:1,copperOz:1}});
const search=call("search_lceda_parts",{queries:["STM32F407VET6"],limit:2});
const page={ok:true,url,title:"学习板",links:[url+"?pinout"],text:"STM32F407VET6，token=hiddenValue data:image/png;base64,"+"A".repeat(1000)};
const device={query:"STM32F407VET6",manufacturerId:"STM32F407VET6",supplierId:"C12345",total:1,
  footprintTitle:"test",pinCount:1,padCount:2,undefinedDirectionPinCount:1,
  symbol:{pins:[{pinNumber:"1",pinName:"test",direction:"Undefined"}]},
  footprint:{pads:[{padNumber:"1",x:2},{padNumber:"1",x:3}]}} as LibraryDevice;
const library=()=>vi.fn(async()=>({status:"ok" as const,items:[device],queriedAt:"fixture"}));
afterEach(()=>vi.restoreAllMocks());

it("无空格中文、查询片段、多链接去重、平衡括号和 IPv6",()=>{
  expect(web.extractUrls(text)).toEqual([url]);
  const q=url+"?a=1&b=2#top", ip="https://[2606:4700:4700::1111]";
  expect(web.extractUrls("("+q+").，"+q+" "+ip+"]. "+url+"(a)).")).toEqual([q,ip,url+"(a)"]);
  expect(web.extractUrls(ip+":443/path.,;!?)]")).toEqual([ip+":443/path"]);
});

it("精工对话由 GPT 依次读取、并行查库计算、根据结果回答，轨迹不保存正文",async()=>{
  const fetch=vi.spyOn(web,"fetchReferencePages").mockResolvedValue([page]);
  const lookup=library(),progress=vi.fn();
  const ask=vi.spyOn(bridge,"askCodex").mockResolvedValueOnce(batch(fetchCall))
    .mockResolvedValueOnce(batch(search,calc)).mockResolvedValueOnce(reply({action:"final",answer:"已核实 C12345"}));
  const result=await studioChat({text,effort:"high"},false,new AbortController().signal,progress,undefined,undefined,undefined,lookup);
  expect(fetch).toHaveBeenCalledWith([url],expect.any(AbortSignal),false);
  expect(lookup).toHaveBeenCalledOnce();
  expect(ask.mock.calls.every(([,o])=>o?.effort==="high")).toBe(true);
  expect(ask.mock.calls[1]![0]).toContain("学习板");
  expect(ask.mock.calls[2]![0]).toMatch(/C12345.*Undefined.*crossSection/s);
  expect(result).toMatchObject({answer:"已核实 C12345",mode:"gpt",libraryCount:1,usage:{input_tokens:30},sources:[{url,ok:true}]});
  if (!("trace" in result)) throw Error("无轨迹");
  expect(result.trace.map(e=>e.type)).toEqual(["turn/start","step/start","tool/call","tool/result","step/end",
    "step/start","tool/call","tool/call","tool/result","tool/result","step/end","step/start","step/end","turn/end"]);
  expect(result.trace.filter(e=>e.type==="tool/result").map(e=>e.name)).toEqual(["fetch_url","search_lceda_parts","calc_pcb"]);
  expect(JSON.stringify([result.trace,ask.mock.calls])).not.toMatch(/hiddenValue|AAAAAA|base64/);
  expect(JSON.stringify(result.trace)).not.toContain("学习板");
  expect(progress).toHaveBeenCalledWith("正在计算电源线宽");
});

it("拒绝未注册工具、越权访问、非法参数与过大批次，错误回灌后仍可直接文本结束",async()=>{
  const fetch=vi.spyOn(web,"fetchReferencePages"),lookup=library();
  const ask=vi.spyOn(bridge,"askCodex")
    .mockResolvedValueOnce(batch(search,search,search,search))
    .mockResolvedValueOnce(batch(call("__proto__"),call("inspect_active_board",{path:"D:/"}),call("fetch_url",{url:"https://untrusted.example"})))
    .mockResolvedValueOnce(batch(call("search_lceda_parts",{queries:["x"],limit:6}),call("lookup_lcsc_part",{lcscId:"C123"}),call("calc_pcb",{kind:"traceWidth",params:{current:"1"}})))
    .mockResolvedValueOnce(batch(call("build_or_modify_board",{action:"build_preset",presetOrModText:"生成这版：555 经典直插款"})))
    .mockResolvedValueOnce(reply("证据不足"));
  const result=await runHardwareHarness({text,lookupLibrary:lookup});
  expect(fetch).not.toHaveBeenCalled();
  expect(lookup).not.toHaveBeenCalled();
  expect(result.answer).toBe("证据不足");
  expect(result.trace.filter(e=>e.type==="tool/result" && !e.ok)).toHaveLength(7);
  expect(ask.mock.calls[4]![0]).toMatch(/未注册工具.*参数无效.*明确授权/s);
});

it("批内和跨步按参数内容去重，异常脱敏，达步数上限仅收束一次",async()=>{
  const lookup=vi.fn().mockRejectedValue(Error("password=hideMe"));
  const ask=vi.spyOn(bridge,"askCodex").mockResolvedValueOnce(batch(search,call(search.name,{limit:2,queries:search.args.queries})))
    .mockResolvedValueOnce(batch(search,calc)).mockResolvedValueOnce(batch(calc));
  const result=await runHardwareHarness({text,maxSteps:2,lookupLibrary:lookup});
  expect(lookup).toHaveBeenCalledOnce();
  expect(ask).toHaveBeenCalledTimes(3);
  expect(ask.mock.calls[2]![0]).toMatch(/缓存.*仅基于已核实工具结果/s);
  expect(result.trace.filter(e=>e.type==="tool/result" && e.cached)).toHaveLength(2);
  expect(JSON.stringify([result,ask.mock.calls])).not.toContain("hideMe");
  expect(result.answer).toContain("calc_pcb");
});

it("取消时中止等待且不再调用模型",async()=>{
  const controller=new AbortController();
  const ask=vi.spyOn(bridge,"askCodex").mockResolvedValue(batch(call("inspect_active_board")));
  const inspect=()=>new Promise(()=>queueMicrotask(()=>controller.abort()));
  await expect(runHardwareHarness({text,signal:controller.signal,inspect})).rejects.toMatchObject({name:"AbortError"});
  await expect(runHardwareHarness({text,signal:controller.signal})).rejects.toMatchObject({name:"AbortError"});
  expect(ask).toHaveBeenCalledOnce();
});

it("同源子页须由模型主动选择，精确查询保留同号焊盘并支持阻抗正反算",async()=>{
  const fetch=vi.spyOn(web,"fetchReferencePages").mockResolvedValueOnce([page]).mockResolvedValueOnce([{...page,url:page.links[0]!}]);
  const ask=vi.spyOn(bridge,"askCodex").mockResolvedValueOnce(batch(fetchCall))
    .mockResolvedValueOnce(batch(call("fetch_url",{url:page.links[0]}),call("lookup_lcsc_part",{lcscId:"C12345"})))
    .mockResolvedValueOnce(batch(call("calc_pcb",{kind:"microstripImpedance",params:{width:8,height:5}}),
      call("calc_pcb",{kind:"targetImpedance",params:{targetImpedance:50,height:5}})))
    .mockResolvedValueOnce(reply("已核对"));
  const r=await runHardwareHarness({text,lookupLibrary:library()});
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(ask.mock.calls.at(-1)![0]).toMatch(/"pads":\[\["1",2,.*\["1",3,.*"impedance".*"width"/s);
  expect(r.trace.filter(e=>e.type==="tool/result" && e.ok)).toHaveLength(5);
});

it("授权绑定用户指定的预设，回灌真实构建、审查、工程和归档摘要",async()=>{
  const outputRoot=await mkdtemp(resolve(".task041-build-"));
  const prompt="生成这版：ESP32-WROOM-32E 经典款";
  const create=call("build_or_modify_board",{action:"build_preset",presetOrModText:prompt});
  const ask=vi.spyOn(bridge,"askCodex");
  vi.spyOn(cli,"probeCliCapabilities").mockResolvedValue({connected:false,hint:"离线回归"} as cli.CliCapabilities);
  vi.spyOn(checks,"runFormatAudit").mockRejectedValue(Error("离线回归"));
  const classic={...fixture.metadata,
    symbol:{unit:"10mil",pins:fixture.pins.map(([pinNumber,pinName,direction,x,y,length,rotation])=>
      ({pinNumber,pinName,direction,x,y,length,rotation}))},
    footprint:{unit:"mil",pads:fixture.pads.map(([padNumber,x,y,width,height,rotation,shape,layerIds])=>
      ({padNumber,x,y,width,height,rotation,shape,layerIds}))},
  } as LibraryDevice;
  const lookup=vi.fn(async()=>({status:"ok" as const,items:[classic],queriedAt:"fixture"}));
  const run=(text:string,extra={})=>studioChat({text,outputRoot,...extra},false,new AbortController().signal,
    vi.fn(),undefined,undefined,undefined,lookup);
  try {
    const request="先查库再"+prompt;
    for (const [input,extra] of [["查库，不"+prompt,{}],[request,{planOnly:true}]] as const) {
      ask.mockResolvedValueOnce(batch(create)).mockResolvedValueOnce(reply("未生成"));
      expect(await run(input,extra)).toMatchObject({trace:expect.arrayContaining([expect.objectContaining({type:"tool/result",ok:false})])});
    }
    expect(lookup).not.toHaveBeenCalled();
    ask.mockResolvedValueOnce(batch(create,create)).mockResolvedValueOnce(reply("本地审查完成"));
    const built=await run(request);
    expect(built).toMatchObject({mode:"draft",audit:{ok:true},officialError:"离线回归"});
    expect(lookup).toHaveBeenCalledOnce();
    if (!("projectDir" in built)) throw Error("构建失败");
    expect(ask.mock.calls.at(-1)![0]).toContain("qualityReview");
    ask.mockResolvedValueOnce(batch(call("inspect_active_board"),call("list_archived_boards"))).mockResolvedValueOnce(reply("初版"));
    await run("对照归档审查当前板",{projectDir:built.projectDir});
    expect(ask.mock.calls.at(-1)![0]).toMatch(/"official":"未检查".*"pads".*"version":1/s);
  } finally {await rm(outputRoot,{recursive:true,force:true});}
},60000);

it.each([["medium",5],["high",6]] as const)("推理档位 %s 的默认工具步数及收束",async(effort,n)=>{
  const ask=vi.spyOn(bridge,"askCodex").mockResolvedValue(batch(calc));
  const r=await runHardwareHarness({text,effort});
  expect(ask).toHaveBeenCalledTimes(n+1);
  expect(r.trace.filter(e=>e.type==="tool/result")).toHaveLength(n);
  expect(r.answer).toBeTruthy();
});
