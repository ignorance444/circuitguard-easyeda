import { expect, it } from "vitest";
import { matchOrder, orderInfo, pcbOrderSchema, readOrder } from "../src/config/pcbOrderSchema.ts";
import { parseWish } from "../src/wish/wishParser.ts";
import { electricalPreflight, runPreflight } from "../src/sim/electricalPreflight.ts";
import { inspectBoard, parseRecordLine, restoreDocumentState } from "../src/index.ts";

it("默认配置、样板区间和颜色材质来自同一份定义",()=>{
  const config = readOrder();
  expect(config).toMatchObject({layers:2,boardMm:{width:70,height:45},material:"FR-4",quantity:5,
    thicknessMm:1.6,copperOz:1,viaProcess:"tented",voltage:"auto"});
  const info = orderInfo(config);
  expect(info.summary).toBe("2层 · 直插+贴片 · 70×45mm · 绿油 · 无铅喷锡 · 普通丝印");
  expect(info.notes.join()).toContain("通常符合");
  for (const key of ["solderMaskColor","surfaceFinish"])
    for (const c of pcbOrderSchema.find(f=>f.key===key)!.choices!) expect(c.palette?.length).toBeGreaterThan(3);
  expect(orderInfo(readOrder({boardMm:{width:19,height:201}})).notes.join()).toMatch(/20 mm.*200 mm.*超出/);
  expect(orderInfo(readOrder({layers:4})).notes.join()).toContain("暂不支持");
});
it("扩展项参与解析、校验与规则提示",()=>{
  const schema = [...pcbOrderSchema,{key:"test",initial:"a",label:"扩展",group:"选项",
    choices:[{value:"a",label:"扩展项",match:/测试项/,note:"测试提示"}]}];
  expect(matchOrder("测试项",schema).patch.test).toBe("a");
  expect(orderInfo(readOrder({},schema),schema).notes).toContain("测试提示");
  expect(()=>readOrder({test:"b"},schema)).toThrow("扩展");
  expect(()=>readOrder({boardMm:{width:0,height:2}})).toThrow("板框");
  expect(()=>readOrder({quantity:999})).toThrow("数量");
});

it("合并自然语言与表单，区分板厚与板框，并保留四层限制",()=>{
  const wish = parseWish("改成黑油沉金、彩色丝印，2oz，1.2mm，过孔开窗，10片，5V，双层，60×40mm",
    {order:{layers:1,voltage:3.3}});
  expect(wish.blocked).toBe(false);
  expect(wish.isProcessQuestion).toBe(false);
  expect(wish.patch).toMatchObject({layers:2,voltage:5,solderMaskColor:"black",surfaceFinish:"enig",silkscreenMode:"color",
    copperOz:2,thicknessMm:1.2,viaProcess:"untented",quantity:10,boardMm:{width:60,height:40}});
  expect(parseWish("四层白板，喷锡").order).toMatchObject({layers:4,solderMaskColor:"white",surfaceFinish:"hasl_leadfree"});
  expect(parseWish("四层白板，喷锡").blocked).toBe(true);
  expect(parseWish("10×2mm").patch).not.toHaveProperty("thicknessMm");
});

it.each(["能不能用彩色丝印","支持沉金吗","可以做有铅喷锡吗"])("正面回答工艺问题 %s",text=>{
  const r = parseWish(text);
  expect(r.isProcessQuestion).toBe(true);
  expect(r.answer).toMatch(/可以.*免费打样/);
  expect(r.answer).not.toMatch(/3.3 V|元/);
  if (text.includes("彩色")) expect(r.answer).toMatch(/白油.*附加费/);
});

function fixture() {
  const records = [
    ["DOCHEAD",undefined,{docType:"PCB",uuid:"example"}],
    ["COMPONENT","a",{attrs:{Designator:"R1"}}],["COMPONENT","b",{attrs:{Designator:"r1"}}],
    ["COMPONENT","c",{}],["NET",JSON.stringify(["NET","FLOAT"]),{}],
    ["PAD","p",{netName:"VCC"}],["PAD","q",{netName:"vcc"}],
    ["PAD","g",{netName:"GND"}],["PAD","s",{netName:"5V_GND"}],
    ["VIA","v",{x:4,y:8,diameter:10,holeDiameter:5,netName:"VCC"}],
  ].map(([type,id,data],i)=>parseRecordLine(JSON.stringify({type,id})+"||"+JSON.stringify(data)+"|",i+1)!);
  return inspectBoard(restoreDocumentState({docType:'PCB',uuid:'example',records},0));
}
it("真实解析记录中的过孔、悬空网络、位号与供电风险",()=>{
  const board = fixture();
  expect(board.vias[0]).toMatchObject({net:"VCC",diameter:10,drill:5});
  const findings = electricalPreflight(board);
  expect(findings.map(f=>f.title)).toEqual(expect.arrayContaining(["单端网络","悬空网络","缺少位号","重复位号","孤立器件","网络同名冲突","电源与地同名风险"]));
  expect(findings.find(f=>f.title==="悬空网络")?.refs).toContain("FLOAT");
  board.pads.push({...board.pads[0]!,net:"GND"});
  expect(electricalPreflight(board).some(f=>f.title.includes("直连"))).toBe(true);
});

it("缺失电源和地时发出提示，仿真器不可用不生成波形",async()=>{
  const board = fixture();
  board.graph.nets = {};
  const r = await runPreflight(board,undefined,{name:"test",probe:async()=>({available:false,hint:"不可用"})});
  expect(r.findings.map(f=>f.title)).toEqual(expect.arrayContaining(["未识别地网","未识别常见电源网"]));
  expect(r.simulator.available).toBe(false);
  expect(r).not.toHaveProperty("waveforms");
});
