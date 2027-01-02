import {afterEach,expect,it,vi} from "vitest";
import {readFile} from "node:fs/promises";
import * as bridge from "../src/agent/codexBridge.ts";
import {studioChat} from "../src/agent/studioChat.ts";
import {readOrder} from "../src/config/pcbOrderSchema.ts";

afterEach(()=>vi.restoreAllMocks());
const order=readOrder({boardMm:{width:80,height:50},surfaceFinish:"enig",quantity:10,silkscreenMode:"color"});
const chat=(text:string,mode="gpt")=>studioChat({text,mode,options:{order}},false,new AbortController().signal,vi.fn());
const noise=/FR-4|1\.6\s*mm|1\s*oz|绿油|无铅喷锡|沉金|过孔盖油|打样|下单|material|thicknessMm|surfaceFinish|solderMask|silkscreenMode|viaProcess|quantity/;

it.each(["给我按键板方案","复核按键板方案"])("%s 仅发送画板信息，工艺只在指定当轮传递",async text=>{
  const ask=vi.spyOn(bridge,"askCodex").mockResolvedValue({mode:"gpt",model:"test",text:"已核对"});
  await chat(text+"，黑油沉金");
  await chat(text);
  const prompts=ask.mock.calls.map(([prompt])=>prompt);
  const contexts=prompts.map(prompt=>{
    const data=JSON.parse(prompt.split("\n").find(line=>line.startsWith("{") && line.includes('"order":'))!);
    return data.context ?? data;
  });
  const board={boardMm:{width:80,height:50},layers:2};
  expect(contexts[0].order).toEqual({...board,solderMaskColor:"black",surfaceFinish:"enig"});
  expect(contexts[1].order).toEqual(board);
  expect(prompts[1]).toContain("严禁主动提及");
  expect(prompts[1]).not.toMatch(noise);
  expect(prompts[1]!.includes("calc_pcb")).toBe(text.startsWith("复核"));
});

it("线宽走本地计算器，明确询问表面工艺时仅提供对应选项",async()=>{
  const ask=vi.spyOn(bridge,"askCodex").mockResolvedValue({mode:"offline",model:"test",reason:"离线"});
  expect(await chat("1A 线宽多宽")).toMatchObject({mode:"calculator",answer:expect.stringMatching(/IPC-2221.*1 oz.*mil.*mm/)});
  expect(ask).not.toHaveBeenCalled();
  expect(await chat("打样选什么表面工艺","offline")).toMatchObject({answer:expect.stringMatching(/无铅喷锡.*沉金/)});
  const prompt=ask.mock.calls[0]![0];
  expect(prompt).toContain("沉金 ENIG");
  expect(prompt).not.toMatch(/绿油|过孔盖油|surfaceFinish|quantity/);
  expect((await chat("80×50 mm 可以吗","offline")).answer).not.toMatch(noise);
});

it("预览摘要只显示板框和铜层",async()=>{
  const app=await readFile("public/app.js","utf8");
  expect(app).toContain("boardSummary(board.estimatedBoardMm,board.stackup");
  expect(app).not.toMatch(/免费打样|FR-4|info\.notes|selected\.(solderMaskColor|surfaceFinish|viaProcess)\.label/);
});
