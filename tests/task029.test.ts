import {afterEach,expect,it,vi} from "vitest";
import {once} from "node:events";
import {readFile} from "node:fs/promises";
import {aiIndicator,buildHint,progressSummary} from "../public/studioStatus.js";
import {isBuildWish} from "../src/wish/wishParser.ts";
import {createAppServer} from "../src/server/appServer.ts";
import {studioChat} from "../src/agent/studioChat.ts";
import * as codex from "../src/agent/codexBridge.ts";
import * as kit from "../src/toolkit/eprj3Toolkit.ts";
import * as cli from "../src/cli/cliCompat.ts";

afterEach(()=>vi.restoreAllMocks());
const signal = new AbortController().signal;
const model = "gpt-6.3-astra";
const direct = {text:"画一块 5V LED 板",direct:true};
const reply = {mode:"gpt" as const,model,text:'{"name":"LED"}'};

it.each(["画一块 5V LED 板","做个闪光电路","帮我弄一块按键板","设计 3.3V 定时器","许愿一个 LED"])
  ("直出制作意图 %s",text=>expect(isBuildWish(text)).toBe(true));
it.each(["R3 干嘛的","看看这块板","看看这个板子有什么问题","1A 需要多宽线","能不能用彩色丝印",
  "能不能做一块 LED 板","怎么设计按键板","请评审我画的 PCB","不要生成工程，先设计 LED 电路","做 LED 板要多宽线"])
  ("问答和评审不调用建板 %s",async text=>{
    const ask=vi.spyOn(codex,"askCodex").mockResolvedValue(reply);
    expect(isBuildWish(text)).toBe(false);
    await expect(studioChat({text,direct:true},true,signal,vi.fn())).rejects.toThrow("制作需求");
    expect(ask).not.toHaveBeenCalled();
  });
it.each(["220V 市电","高压","大电流","3000mA","锂电充放电","射频","高速差分"])
  ("拒绝 %s，直出和手动均不调用模型",async unsafe=>{
    const ask=vi.spyOn(codex,"askCodex").mockResolvedValue(reply);
    const text="画一块"+unsafe+"电路板";
    for(const auto of [true,false])
      await expect(studioChat({text,direct:auto,confirmed:true},true,signal,vi.fn())).rejects.toThrow(/禁止|不支持/);
    expect(ask).not.toHaveBeenCalled();
  });

it("问答 SSE 单行进度与实际模型调用分开，超时回退红灯，下次调用恢复绿灯",async()=>{
  let timeout=true;
  vi.spyOn(codex,"askCodex").mockImplementation(async(_,opts)=>{
    opts?.onStart?.(model);
    return timeout ? {mode:"offline",model,reason:"本地 GPT 响应超时"} : {...reply,text:"限流。"};
  });
  const server=createAppServer().listen(0,"127.0.0.1");
  try {
    await once(server,"listening");
    const addr=server.address();
    if (!addr || typeof addr==="string") throw Error();
    for (timeout of [true,false]) {
      const res=await fetch("http://127.0.0.1:"+addr.port+"/api/chat/stream",{
        method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({text:"R3 干嘛的"})});
      const raw=await res.text();
      expect(raw).not.toMatch(/0\.3\s*ms|durationMs|探测本地 Codex|启动 gpt-6.3-astra|已完成|生成工艺提示|解析需求与工艺/);
      expect(raw.match(/event: progress/g)).toHaveLength(1);
      const states=raw.split("\n\n").filter(s=>s.startsWith("event: ai")).map(s=>aiIndicator(JSON.parse(s.split("data: ")[1]!)));
      expect(states[0]).toMatchObject({model,css:"online",detail:"正在使用"});
      expect(states[1]).toMatchObject(timeout?{css:"offline",detail:"响应超时"}:{css:"online",detail:"就绪"});
    }
  } finally {server.close();}
  expect(aiIndicator({state:"disabled",model})).toMatchObject({css:"offline",detail:"离线规则"});
  expect(await readFile("public/styles.css","utf8")).toMatch(/#gpt\.offline \.dot[^{]*\{ background: #E11D48/);
});

it("仅有具体方案才显示手动建板入口，每种拦截有反馈",async()=>{
  const ask=vi.spyOn(codex,"askCodex").mockResolvedValue({...reply,text:"【方案】\nLED 串电阻。\n请点击「生成工程」。"});
  expect(await studioChat({text:direct.text},false,signal,vi.fn())).toMatchObject({planned:true,answer:"LED 串电阻。"});
  ask.mockResolvedValue({...reply,text:"你想做什么？"});
  expect(await studioChat({text:"你好"},false,signal,vi.fn())).toMatchObject({planned:false});
  const ready={mode:"gpt",designText:direct.text,sending:false,direct:false};
  expect(buildHint(ready)).toBe("");
  for(const change of [{sending:true},{designText:""},{mode:"offline"},{direct:true}])
    expect(buildHint({...ready,...change})).toBeTruthy();
  const js=await readFile("public/app.js","utf8");
  const click=js.slice(js.indexOf('$("build").onclick'),js.indexOf('$("calcKind").onchange'));
  expect(click).not.toContain("isTrusted");
  expect(click).toContain("if (hint) return say(hint)");
  expect(click).toContain("await build(designText,id,false)");
  expect(js).toContain('return say($("sizeHint").textContent)');
  expect(js).toContain('await stream("project/build-from-wish"');
  expect(js).toContain("await loadProject(result.projectDir");
  expect(await readFile("public/index.html","utf8")).toContain('id="direct" checked');
});

function fixture() {
  const ask=vi.spyOn(codex,"askCodex").mockResolvedValue(reply);
  vi.spyOn(kit,"parseDesign").mockReturnValue({board:{width:2756,height:1772,layers:2}} as ReturnType<typeof kit.parseDesign>);
  vi.spyOn(kit,"buildProject").mockResolvedValue({projectDir:"Board-test/project",file:"design.json",log:""});
  vi.spyOn(kit,"runNetlistAudit").mockResolvedValue({ok:true});
  vi.spyOn(kit,"runLocalErc").mockResolvedValue({errors:[],warnings:[]});
  vi.spyOn(kit,"runLocalDrc").mockResolvedValue({mode:"routed",errors:0,warnings:0});
  const pads=vi.spyOn(kit,"runPadCheck").mockResolvedValue({errors:[{msg:"R1 焊盘重叠"}],warnings:[]});
  const probe=vi.spyOn(cli,"probeCliCapabilities").mockResolvedValue({connected:false} as cli.CliCapabilities);
  return {ask,pads,probe};
}
it("最多修正两轮，反馈上一版与具体错误，保留目录且不进入官方检查",async()=>{
  const {ask,probe}=fixture(), progress=vi.fn();
  await expect(studioChat(direct,true,signal,progress)).rejects.toThrow(/修正 2 轮[\s\S]*R1 焊盘重叠[\s\S]*Board-test/);
  expect(ask).toHaveBeenCalledTimes(3);
  expect(ask.mock.calls[1]![0]).toMatch(/previous.*LED.*R1 焊盘重叠/);
  expect(progress.mock.calls.map(c=>c[0]).filter(s=>s.includes("自动修正"))).toEqual([
    "发现 1 处问题，正在自动修正（第 1/2 轮）","发现 1 处问题，正在自动修正（第 2/2 轮）"]);
  expect(probe).not.toHaveBeenCalled();
});
it("修正期间额度耗尽立即停止，返回目录和真实原因",async()=>{
  const {ask}=fixture();
  ask.mockResolvedValueOnce(reply).mockResolvedValueOnce({mode:"offline",reason:"额度耗尽",model});
  await expect(studioChat(direct,true,signal,vi.fn())).rejects.toThrow(/额度耗尽[\s\S]*Board-test/);
  expect(ask).toHaveBeenCalledTimes(2);
});
it.each([["做个按键板",5],["画一块 3.3V LED 板",3.3]])("直出按描述合并默认工艺，网表报错修复后停止重试 %s",async(text,voltage)=>{
  const {ask,pads}=fixture();
  vi.mocked(kit.runNetlistAudit).mockRejectedValueOnce(Error("网表不一致"));
  pads.mockResolvedValue({errors:[],warnings:["极性"]});
  const result=await studioChat({text,direct:true,options:{order:{layers:2}}},true,signal,vi.fn());
  expect(ask.mock.calls[0]![0]).toContain('"voltage":'+voltage);
  expect(ask.mock.calls[0]![0]).toContain('"assemblyMode":"mixed"');
  expect(ask.mock.calls[1]![0]).toContain("网表不一致");
  expect(ask).toHaveBeenCalledTimes(2);
  expect(result).toMatchObject({repairs:1,warningCount:1,official:undefined});
  expect(progressSummary("project/build-from-wish",result)).toContain("本地校验通过");
});
