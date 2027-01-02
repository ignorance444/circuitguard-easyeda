import { afterEach, expect, it, vi } from "vitest";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { popularBoards, selectedBoard } from "../src/toolkit/popularBoards.ts";
import { studioChat } from "../src/agent/studioChat.ts";
import * as cli from "../src/cli/cliCompat.ts";
import * as checks from "../src/cli/drcRunner.ts";
import type { LibraryDevice } from "../src/cli/libraryLookup.ts";
import { parseDocumentFile } from "../src/parser/recordParser.ts";
import { restoreProjectDocumentStates } from "../src/semantic/documentState.ts";
import { inspectBoard, inspectProject } from "../src/semantic/inspectBoard.ts";
import { createViewer, propertyMarkup, setSilkColor } from "../public/viewer.js";
import { chatHistory } from "../public/chatHistory.js";
import fixture from "./fixtures/task035-C2973652.json";

afterEach(()=>vi.restoreAllMocks());
// 4.1.140 无头实测 C2973652。离线测试验证建板和回读，官方验收另跑。
const classic={
  ...fixture.metadata,
  symbol:{unit:"10mil",pins:fixture.pins.map(([pinNumber,pinName,direction,x,y,length,rotation])=>
    ({pinNumber,pinName,direction,x,y,length,rotation}))},
  footprint:{unit:"mil",pads:fixture.pads.map(([padNumber,x,y,width,height,rotation,shape,layerIds])=>
    ({padNumber,x,y,width,height,rotation,shape,layerIds}))},
} as LibraryDevice;

it.each(["ESP32","ESP32-S3","STM32","RP2040","555","闪灯","定时","电源指示板"])("%s 只合并精确料号的 CLI 结果",family=>{
  const cards=popularBoards(family,[classic]);
  expect([2,3]).toContain(cards.length);
  expect(cards[0]?.tag).toBe(family==="RP2040"?"仅电源示例":"推荐");
  if(family==="RP2040") expect(cards[0]?.summary).toContain("不能启动");
  for (const card of cards) {
    expect(selectedBoard(card.buildPrompt,"")?.id).toBe(card.id);
    if (card.chipQuery==="C2973652") expect(card).toMatchObject({supplierId:"C2973652",pinCount:39,padCount:47,
      footprintTitle:classic.footprintTitle,datasheetUrl:classic.datasheetUrl});
    else {
      expect(card.supplierId).toBeUndefined();
      expect(card.datasheetUrl).toBeUndefined();
      expect(card.padCount).toBeUndefined();
    }
  }
});

it.each(["选第 2 款","点击卡片"])("%s 生成真实经典款，历史恢复卡片并从 PCB 回读属性",async action=>{
  const dir=await mkdtemp(resolve(".task035-"));
  try {
    vi.spyOn(cli,"probeCliCapabilities").mockResolvedValue({connected:false} as cli.CliCapabilities);
    vi.spyOn(checks,"runFormatAudit").mockRejectedValue(Error("离线回归"));
    const lookup=vi.fn(async()=>({status:"ok" as const,items:[classic],queriedAt:"fixture"}));
    const chat=(text:string,history:string[]=[])=>studioChat({text,history,outputRoot:dir},false,
      new AbortController().signal,vi.fn(),undefined,undefined,undefined,lookup);
    const first=await chat("做一块esp32最小系统板");
    const history=chatHistory([]);
    history.append(first.answer,false,true,first);
    const saved=chatHistory(JSON.parse(JSON.stringify(history.entries))).entries[0].messages[0];
    expect(saved.presets).toHaveLength(3);
    expect(selectedBoard("按推荐的做",saved.text)?.chipQuery).toBe("C3013945");
    expect(selectedBoard("选第 2 款吗？",saved.text)).toBeUndefined();
    expect(selectedBoard("C2973652",saved.text)?.id).toBe(saved.presets[1].id);
    const result=await chat(action==="点击卡片"?saved.presets[1].buildPrompt:action,["助手 "+saved.text]);
    expect(lookup).toHaveBeenLastCalledWith(["C2973652"],expect.objectContaining({forceRefresh:true}));
    expect(result).toMatchObject({mode:"draft",audit:{ok:true},drc:{errors:0}});
    const board=await inspectProject(join(result.projectDir,"MCU_C2973652.eprj3"));
    const u=board.components.find(c=>c.designator==="U1")!;
    expect(board.pads.filter(p=>p.componentId===u.id)).toHaveLength(47);
    expect(u.properties).toMatchObject({key:{manufacturer:classic.manufacturer || undefined,manufacturerId:classic.manufacturerId,supplierId:"C2973652"},
      basic:{footprintName:classic.footprintTitle},more:{datasheet:classic.datasheetUrl}});
    expect(await readFile(join(result.projectDir,"sch/Schematic1/P1.esch2"),"utf8")).toContain(classic.datasheetUrl);
  } finally {await rm(dir,{recursive:true,force:true});}
},30000);

const row=(type:string,id:string,p:unknown)=>JSON.stringify({type,id})+"||"+JSON.stringify(p)+"|\n";
function boardWith(url:string) {
  const raw=row("DOCHEAD","d",{docType:"DEVICE",uuid:"d"})+row("META","META",{title:"chip",attributes:{
    Manufacturer:"<img onerror=x>", "Manufacturer Part":"x",Supplier:"vendor","Supplier Part":"abc",
    "Add into BOM":"no","3D Model Title":"model",Datasheet:url,"JLCPCB Part Class":"class",
    "Supplier Footprint":"SOP","LCSC Part Name":"item",Description:"<script>",Value:"10",
    ...Object.fromEntries(Array.from({length:30},(_,i)=>["foo"+i,"\u0001bar"]))}})+
    row("DOCHEAD","b",{docType:"PCB",uuid:"p"})+row("COMPONENT","c",{layerId:2,x:100,y:-67.8,angle:90,
      attrs:{Device:"d",Name:"name","Unique ID":"z",Designator:"U1",FootprintName:'{"name":"fp"}'}})+
    row("COMPONENT","empty",{});
  const {documents}=restoreProjectDocumentStates(parseDocumentFile(raw,"p.epcb2"));
  return inspectBoard(documents[1]!,documents);
}
it("四组属性、缺失值、转义和仅预览的色值",()=>{
  const b=boardWith("https://example.org/a?x=1&y=2"),v=createViewer(b);
  const [c,empty]=b.components;
  const p=c!.properties;
  expect(p.location).toMatchObject({layerId:2,layerName:"底层",xMm:2.54,yMm:-1.722,rotation:90,locked:undefined});
  expect(p.basic).toMatchObject({id:"c",designator:"U1",deviceName:"chip",uniqueId:"z",name:"name",addIntoBom:false,model3D:"model",footprintName:"fp"});
  expect(p.key).toMatchObject({manufacturerId:"x",supplierId:"abc",value:"10"});
  expect(p.more).toMatchObject({jlcClass:"class",lcscPartName:"item",supplierFootprint:"SOP",extra:{foo0:"bar"}});
  expect(Object.keys(p.more.extra)).toHaveLength(20);
  expect(empty!.properties.key.supplierId).toBeUndefined();
  expect(empty!.properties.location.xMm).toBeUndefined();
  expect(propertyMarkup(v)).toContain("点击画布上的器件");
  const html=propertyMarkup(v,c);
  for (const title of ["所在位置","基础属性","关键属性","更多属性","在对话中修改","2.540","&lt;img","https://example.org/a?x=1&amp;y=2"])
    expect(html).toContain(title);
  expect(html).not.toMatch(/<script|<img/);
  setSilkColor(v,"c","#123abc");
  expect(propertyMarkup(v,c)).toContain("#123abc");
  expect(p.location.silkColor).not.toBe("#123abc");
  setSilkColor(v,"c");
  expect(propertyMarkup(v,c)).toBe(html);
});
it.each(["javascript:alert(1)","https://user:pass@example.org/","https://host\u0001name/","file:///D:/a","data:text/html,x"])("过滤 %s",url=>{
  const b=boardWith(url);
  expect(b.components[0]!.properties.more.datasheet).toBeUndefined();
  expect(propertyMarkup(createViewer(b),b.components[0])).not.toContain("href=");
});

const sample="D:/1下载/ProPrj_立创.泰山派4M（RK3588）开发板_2026-12-24.epro2";
it.skipIf(!existsSync(sample))("泰山派4M 全板只读提取保留 1497 个器件和 37480 段走线",async()=>{
  const start=performance.now(),b=await inspectProject(sample);
  expect(b.components).toHaveLength(1497);
  expect(b.traces).toHaveLength(37480);
  expect(b.components.some(c=>c.properties.key.supplierId)).toBe(true);
  expect(performance.now()-start).toBeLessThan(30000);
},45000);
