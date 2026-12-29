import {afterEach,expect,it,vi} from "vitest";
import {readFile} from "node:fs/promises";
import {autoDrcHint,projectChecks} from "../public/projectChecks.js";
import {matchOrder,orderInfo,pcbOrderSchema,readOrder} from "../src/config/pcbOrderSchema.ts";
import {parseWish} from "../src/wish/wishParser.ts";
import {studioChat} from "../src/agent/studioChat.ts";
import * as codex from "../src/agent/codexBridge.ts";
import * as cli from "../src/cli/cliCompat.ts";
import * as kit from "../src/toolkit/eprj3Toolkit.ts";

afterEach(()=>vi.restoreAllMocks());

it("规格面板只渲染三项，常规尺寸无底行，异常尺寸保留提示",async()=>{
  const visible=pcbOrderSchema.filter(f=>!f.uiHidden);
  expect(visible.map(f=>f.key)).toEqual(["layers","assemblyMode","boardMm"]);
  expect(visible.map(f=>f.label)).toEqual(["板层","封装工艺","板框尺寸"]);
  const info=orderInfo(readOrder({surfaceFinish:"enig",silkscreenMode:"color"}));
  expect(info.summary).toBe("2层 · 直插+贴片 · 70×45mm");
  expect(info.sizeWarnings).toEqual([]);
  const warnings=(width:number,height:number)=>orderInfo(readOrder({boardMm:{width,height}})).sizeWarnings;
  expect(warnings(20,200)).toEqual([]);
  expect(warnings(19,201)).toHaveLength(2);
  const app=await readFile("public/app.js","utf8");
  expect(app).toContain("pcbOrderSchema.filter(f=>!f.uiHidden)");
  expect(app).toContain('for (const f of visibleFields)');
  expect(app).toContain('$("sizeHint").textContent = info.sizeWarnings');
  expect(app).not.toContain('$("sizeHint").textContent = info.notes');
});

it("隐藏工艺仍能对话配置与问答",()=>{
  expect(matchOrder("彩色丝印沉金，黑油，2oz，1.2mm，塞孔，10片").patch).toMatchObject({
    silkscreenMode:"color",surfaceFinish:"enig",solderMaskColor:"black",copperOz:2,thicknessMm:1.2,
    viaProcess:"plugged",quantity:10,
  });
  expect(parseWish("能不能用彩色丝印").answer).toMatch(/可以.*白油/);
  expect(parseWish("支持沉金吗").answer).toContain("沉金 ENIG");
});

it("默认开启，只有连接的单 PCB 工程在规模上限内自动检查",async()=>{
  const html=await readFile("public/index.html","utf8");
  expect(html).toMatch(/打开工程后自动检查 DRC<input id="autoDrc"[^>]*checked/);
  const board={readOnly:false,pcbCount:1,components:{length:200},traces:{length:5000}};
  expect(autoDrcHint(board,true,true)).toBe("");
  expect(autoDrcHint(board,false,true)).toContain("手动");
  expect(autoDrcHint(board,true,false)).toContain("未连接");
  for(const change of [{pcbCount:0},{pcbCount:2},{readOnly:true}])
    expect(autoDrcHint({...board,...change},true,true)).toBeTruthy();
  for(const change of [{components:{length:201}},{traces:{length:5001}}])
    expect(autoDrcHint({...board,...change},true,true)).toBe("工程较大，点此手动检查");
});

it.each(["simulate","drc"])("%s 不重入，切换后旧结果和清理不影响新工程",async key=>{
  const checks=projectChecks(), success=vi.fn(), failure=vi.fn(), refresh=vi.fn();
  let finish!:(v:string)=>void, oldSignal!:AbortSignal;
  const task=vi.fn((signal:AbortSignal)=>new Promise<string>(resolve=>{oldSignal=signal;finish=resolve;}));
  const first=checks.run(key,task,success,failure,refresh);
  await checks.run(key,task,success,failure,refresh);
  expect(task).toHaveBeenCalledOnce();
  checks.reset();
  expect(oldSignal.aborted).toBe(true);
  const oldFinish=finish;
  const latest=checks.run(key,task,success,failure,refresh);
  oldFinish("旧工程");
  await first;
  expect(checks.busy(key)).toBe(true);
  expect(success).not.toHaveBeenCalled();
  finish("新工程");
  await latest;
  expect(success.mock.calls).toEqual([["新工程"]]);
  await checks.run(key,async()=>{throw Error("超时");},success,failure,refresh);
  expect(failure).toHaveBeenCalledOnce();
  expect(checks.busy(key)).toBe(false);
});

it("清理模型仍然返回的状态尾句，不在正文提示按钮",async()=>{
  const ask=vi.spyOn(codex,"askCodex").mockResolvedValue({mode:"gpt",model:"test",
    text:"使用 5 V。\n当前状态：方案已确认，工程尚未生成，ERC、网表同步及 DRC 均未检查。"});
  const response=await studioChat({text:"确认 LED 方案"},false,new AbortController().signal,()=>{});
  expect(ask.mock.calls[0]![0]).toContain("禁止在末尾复述方案状态");
  expect(response).toMatchObject({answer:"使用 5 V。"});
});

it.each(["成功","断开","失败"])("生成后按顺序核验，官方检查%s时保留真实状态",async state=>{
  vi.spyOn(codex,"askCodex").mockResolvedValue({mode:"gpt",model:"test",text:"{}"});
  vi.spyOn(kit,"parseDesign").mockReturnValue({board:{width:2756,height:1772,layers:2}} as ReturnType<typeof kit.parseDesign>);
  vi.spyOn(kit,"buildProject").mockResolvedValue({projectDir:"generated",file:"design.json",log:""});
  const calls=[
    vi.spyOn(kit,"runNetlistAudit").mockResolvedValue({ok:true}),
    vi.spyOn(kit,"runLocalErc").mockResolvedValue({errors:[],warnings:[]}),
    vi.spyOn(kit,"runLocalDrc").mockResolvedValue({errors:0,mode:"routed",warnings:0}),
    vi.spyOn(kit,"runPadCheck").mockResolvedValue({errors:[],warnings:[]}),
    vi.spyOn(cli,"probeCliCapabilities").mockResolvedValue({connected:state!=="断开",hint:"未连接"} as cli.CliCapabilities),
  ];
  const report={erc:[{uuid:"s",problems:[]}],sync:{ok:true},drc:{uuid:"p",problems:["间距"]}};
  const check=vi.fn(async()=>{if(state==="失败") throw Error("同步超时"); return report;});
  const result=await studioChat({text:"LED",confirmed:true},true,new AbortController().signal,()=>{},undefined,check);
  const order=calls.map(call=>call.mock.invocationCallOrder[0]!);
  expect(order).toEqual([...order].sort((a,b)=>a-b));
  if(state==="断开") expect(check).not.toHaveBeenCalled();
  else {
    expect(check).toHaveBeenCalledWith("generated");
    expect(check.mock.invocationCallOrder[0]).toBeGreaterThan(order.at(-1)!);
  }
  expect(result).toMatchObject(state==="成功" ? {official:report} :
    {projectDir:"generated",officialError:state==="断开"?"未连接":"同步超时",official:undefined});
});
