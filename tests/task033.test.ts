import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { runInNewContext } from "node:vm";
import * as cli from "../src/cli/lcedaCli.ts";
import * as compat from "../src/cli/cliCompat.ts";
import * as checks from "../src/cli/drcRunner.ts";
import { lookupDevicesViaCli, type LibraryDevice } from "../src/cli/libraryLookup.ts";
import { studioChat } from "../src/agent/studioChat.ts";
import { parseDesign } from "../src/toolkit/eprj3Toolkit.ts";
import { mcuStarter } from "../src/toolkit/mcuStarterBuilder.ts";
import { chatHistory } from "../public/chatHistory.js";
import { renderMarkdown } from "../public/markdown.js";
import fixture from "./fixtures/task033-C3013945.json";

afterEach(()=>{ vi.restoreAllMocks(); vi.useRealTimers(); });

// 本机 4.1.140 实测几何，按字段压缩。离线回归只验证生成文件，不能替代官方验收。
const d:LibraryDevice={
  ...fixture.metadata,
  symbol:{unit:"10mil",pins:fixture.pins.map(([pinNumber,pinName,direction,x,y,length,rotation])=>
    ({pinNumber,pinName,direction,x,y,length,rotation}))},
  footprint:{unit:"mil",pads:fixture.pads.map(([padNumber,x,y,width,height,rotation,shape,layerIds])=>
    ({padNumber,x,y,width,height,rotation,shape,layerIds}))},
} as LibraryDevice;
const signal=new AbortController().signal;
const lookup=vi.fn(async()=>({status:"ok" as const,items:[d],queriedAt:"test"}));
const chat=(text:string,history:string[]=[],direct=false,outputRoot?:string)=>studioChat(
  {text,history,direct,outputRoot},direct,signal,vi.fn(),undefined,async()=>{throw Error("副本超时");},undefined,lookup);
const recommendation="助手 推荐 **C3013945（ESP32-S3-WROOM-1U-N16R2）**，先画 80×50 mm 双层板。";

it("跨检索词按 C 编号去重，先选手册，再选资料较完整的同一条记录",async()=>{
  vi.spyOn(compat,"probeCliCapabilities").mockResolvedValue({status:"ok",connected:true,version:"033"} as compat.CliCapabilities);
  vi.spyOn(cli,"openBareHeadless").mockResolvedValue({ok:true,value:{sessionId:"test",headless:true}});
  vi.spyOn(cli,"closeSession").mockResolvedValue({ok:true,value:{sessionId:"test",status:"closed"}});
  const groups=["ESP32","ESP32-S3","ESP32-S3-WROOM"].map((query,i)=>({query,total:1,devices:[
    {...fixture.metadata,query,supplierId:"C9900027631",pins:d.symbol.pins,pads:i===1?null:d.footprint.pads,
      datasheetUrl:i?"https://example.org/test":""}]}));
  vi.spyOn(cli,"invokeCode").mockResolvedValue({ok:true,value:groups});
  const result=await lookupDevicesViaCli(groups.map(g=>g.query));
  expect(result.items).toHaveLength(1);
  expect(result.items[0]).toMatchObject({supplierId:"C9900027631",query:"ESP32-S3-WROOM",datasheetMissing:false,padCount:49});
});

it("第一轮给出简洁推荐，明细单独渲染",async()=>{
  const result=await chat("来吧，帮我做一个esp32最小系统板",[],true);
  expect(result).toMatchObject({mode:"clarification",libraryCount:1,libraryReport:expect.stringContaining(d.datasheetUrl)});
  expect(result.answer).toMatch(/^推荐 \*\*C3013945.*3\.3 V/);
  expect(result.answer.length).toBeLessThan(150);
  expect(result.answer).not.toMatch(/查库结果|待确认|Undefined|https:|\p{Extended_Pictographic}/u);
  expect(renderMarkdown(result.libraryReport)).toContain('href="'+d.datasheetUrl+'"');
});

it.each(["按推荐的做","C3013945"])("%s 生成可编辑的实测几何工程，副本超时不假报通过",async text=>{
  vi.spyOn(compat,"probeCliCapabilities").mockResolvedValue({connected:true} as compat.CliCapabilities);
  vi.spyOn(checks,"runFormatAudit").mockRejectedValue(Error("格式超时"));
  const dir=await mkdtemp(resolve(".task033-"));
  try {
    const r=await chat(text,[recommendation],text==="C3013945",dir);
    expect(lookup).toHaveBeenLastCalledWith(["C3013945"],expect.objectContaining({forceRefresh:true}));
    expect(r).toMatchObject({mode:"draft",audit:{ok:true},erc:{errors:[]},drc:{errors:0},pads:{errors:[]},officialError:"副本超时"});
    expect(r.answer).toContain("未完成");
    expect(r.answer).not.toContain("DRC 0");
    expect((await readdir(r.projectDir)).some(name=>name.endsWith(".eprj3"))).toBe(true);
    const raw=await readFile(r.file,"utf8"), design=JSON.parse(raw);
    expect(()=>parseDesign(raw)).toThrow("CLI");
    expect(design.board).toEqual({width:3150,height:1969,layers:2});
    const u=design.parts[0];
    expect(u.symbol.pins).toHaveLength(41);
    expect(u.footprint.pads).toHaveLength(49);
    expect(u.footprint.pads.filter(p=>p[0]==="41")).toHaveLength(9);
    expect(u.footprint.pads.find(p=>p[0]==="15")).toEqual(["15",-275,-350.195,35.433,59.055,0]);
    expect(Object.entries(u.pins).filter(([,net])=>net!=="NC")).toEqual([["1","GND"],["2","3V3"],["40","GND"],["41","GND"]]);
    const pcb=await readFile(join(r.projectDir,"pcb","PCB1.epcb2"),"utf8");
    expect(pcb.match(/"type":"PAD_NET"/g)).toHaveLength(49+8);
    expect(pcb.match(/"num":"41"/g)).toHaveLength(9);
    expect(pcb).not.toMatch(/"padNet":"(?:NC|RF|IO\d+)"/);
  } finally { await rm(dir,{recursive:true,force:true}); }
},30000);

it.each(["N16R2","就用这个","用推荐的","直接生成","先画","开始画","确认","C3013945 画出来"])("%s 精确复查选定编号，不接受其他料号",async text=>{
  lookup.mockResolvedValueOnce({status:"ok",items:[{...d,supplierId:"C9900027631"}],queriedAt:"test"});
  const result=await chat(text,text.startsWith("C")?[]:[recommendation]);
  expect(lookup).toHaveBeenLastCalledWith(["C3013945"],expect.objectContaining({forceRefresh:true}));
  expect(result.answer).toContain("未核实 C3013945");
  expect(result).not.toHaveProperty("projectDir");
});
it.each(["不要直接生成 C3013945","C3013945 可以直接生成吗？"])("%s 不触发建板",async text=>{
  const result=await studioChat({text,history:[recommendation],mode:"offline",outputRoot:"relative"},false,signal,vi.fn());
  expect(result).not.toHaveProperty("projectDir");
});
it("不接受伪造来源、缺脚和不明确电源名",()=>{
  const board={width:2756,height:1772,layers:2};
  const modified=structuredClone(d);
  modified.symbol.pins!.find(p=>p.pinNumber==="2")!.pinName="VDD_IO";
  expect(()=>mcuStarter(modified,board)).toThrow("电源");
  modified.footprint.pads!.pop();
  expect(()=>mcuStarter(modified,board)).toThrow("完整");
});

it("历史气泡恢复折叠明细，复制原文并在剪贴板失败时回退",async()=>{
  vi.useFakeTimers();
  const js=await readFile("public/app.js","utf8");
  const messages=[],children=[],writeText=vi.fn().mockResolvedValue(undefined);
  const field={select:vi.fn(),remove:vi.fn()},execCommand=vi.fn(()=>true);
  const document={body:{append:vi.fn()},execCommand,createElement:(tag:string)=>tag==="textarea"?field:
    {lastElementChild:{append:c=>children.push(c)}}};
  const render=runInNewContext(js.slice(js.indexOf("async function copyAnswer"),js.indexOf("function say("))+"\nrenderMessage",{
    navigator:{clipboard:{writeText}},document,renderMarkdown,icon:()=>"",setTimeout,clearTimeout,$:()=>({append:m=>messages.push(m)})});
  const chats=chatHistory([]),raw="推荐 **C3013945**";
  chats.append(raw,false,true,{libraryReport:"[手册]("+d.datasheetUrl+") <script>",libraryCount:1});
  const saved=chatHistory(JSON.parse(JSON.stringify(chats.entries))).entries[0].messages[0];
  render("用户",true);
  expect(children).toHaveLength(0);
  render(saved.text,saved.user,saved);
  const [details,button]=children;
  expect(details.className).toBe("lookup-details");
  expect(details.open).toBeFalsy();
  expect(details.innerHTML).toContain("<summary>查库明细（1 个型号）</summary>");
  expect(details.innerHTML).toContain("&lt;script&gt;");
  await button.onclick();
  expect(writeText).toHaveBeenCalledWith(raw);
  expect(button.textContent).toBe("已复制");
  vi.advanceTimersByTime(1500);
  expect(button.textContent).toBe("复制");
  writeText.mockRejectedValue(Error());
  await button.onclick();
  expect(field.value).toBe(raw);
  expect(execCommand).toHaveBeenCalledWith("copy");
  expect(field.remove).toHaveBeenCalled();
  execCommand.mockReturnValue(false);
  await button.onclick();
  expect(button.textContent).toBe("复制失败");
});
