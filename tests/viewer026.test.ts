import { expect, it } from "vitest";
import { parseRecordLine } from "../src/parser/recordParser.ts";
import { restoreDocumentState } from "../src/semantic/documentState.ts";
import { inspectBoard, inspectProject } from "../src/semantic/inspectBoard.ts";
import { copperMarkup, createViewer, filterMarkup, filterState, layerMarkup,
  layerVisible, setLayerView, toggleFilter, visible } from "../public/viewer.js";

type Row=[string,string,unknown];
function snapshot(rows:Row[]) {
  const records=rows.map(([type,id,p],i)=>parseRecordLine(
    JSON.stringify({type,id})+"||"+JSON.stringify(p)+"|",i+1)!);
  return inspectBoard(restoreDocumentState({docType:"PCB",uuid:"p",records},0));
}
const layer=(id:number,use=true):Row=>["LAYER",JSON.stringify(["LAYER",id]),{use,layerName:"original"}];
const line=(layerId:number,netName=""):Row=>["LINE","l"+layerId,{layerId,netName,startX:0,startY:2,endX:8,endY:9,width:2}];
const path=[["R",0,100,100,80],["CIRCLE",25,50,10]];
function four() {
  return snapshot([layer(2),layer(1),layer(15,false),layer(17,false),layer(5),line(16,"A"),line(15,"GND"),line(14),
    ["POUR","c",{layerId:15,path,netName:"GND"}],["FILL","f",{layerId:16,path}],
    ["REGION","r",{layerId:1,regionType:"PROHIBIT",path}],
    ["POLY","p",{layerId:11,path:path[0]}],["STRING","s",{layerId:13,x:8,y:7,text:"板名"}],
    ["PAD","a",{centerX:12,centerY:3,layerId:15,defaultPad:{width:6},netName:"GND"}],
    ["PAD","h",{centerX:20,centerY:2,layerId:12,hole:{width:5,height:5},plated:false}],
    ["VIA","v",{x:10,y:20,diameter:12,layerId:16,netName:"A"}]]);
}

it("读取仓库真实双层模板的物理叠层和厚度，不把停用内层算入铜箔",async()=>{
  const b=await inspectProject("vendor/easyeda-eprj3-skill/templates/pcb.epcb2");
  expect(b.layers.filter(l=>l.kind==="copper").map(l=>l.id)).toEqual([1,2]);
  expect(b.stackup).toMatchObject([{id:1,name:"顶层",thicknessMil:1.379},
    {kind:"dielectric",name:"FR-4 介质",thicknessMil:59.449},{id:2,name:"底层",thicknessMil:1.378}]);
  expect(b.objectCounts.outlines).toBe(1);
});

it("从乱序定义和实际内层铜线恢复四层，安装孔与焊盘分别计数",()=>{
  const b=four();
  expect(b.stackup.map(l=>l.id ?? l.name)).toEqual([1,"FR-4 介质",15,"FR-4 介质",16,"FR-4 介质",2]);
  expect(b.stackupNote).toContain("参考层叠顺序");
  expect(b.layers.find(l=>l.id===15)).toMatchObject({kind:"copper",group:"inner",name:"内层1",count:3,copperOrder:2});
  expect(b.layers.find(l=>l.id===16)).toMatchObject({count:3,copperOrder:3});
  expect(b.layers.find(l=>l.id===17)).toBeUndefined();
  expect(b.traces.map(t=>t.layerId)).toEqual([16,15]);
  expect(b.objectCounts).toEqual({components:0,silk:0,traces:2,pads:1,vias:1,holes:1,texts:1,
    outlines:1,lines:1,keepouts:1,pours:1,fills:1});
  expect(b.pours[0]?.d.match(/M/g)).toHaveLength(2);
  expect(b.graph.nets.A).toEqual([]);
});

it("异常路径、非禁止区域与未知层名称不会生成不安全图元",()=>{
  const b=snapshot([["FILL","bad",{layerId:1,path:[...path,[0,0,"L",0,"<svg>"]]}],
    ["REGION","other",{layerId:1,path,regionType:"OTHER"}],
    ["LAYER","custom",{layerId:101,layerName:'<script>"'}],line(101),line(105)]);
  expect(b.fills).toEqual([]);
  expect(b.keepouts).toEqual([]);
  expect(b.layers.find(l=>l.id===105)?.name).toBe("层 105");
  const html=layerMarkup(createViewer(b),b);
  expect(html).toContain("&lt;script&gt;");
  expect(html).not.toContain("<script>");
});

it("铜层胶囊、空层、非铜层、独显和眼睛开关使用一致的图层映射",()=>{
  const b=four(), v=createViewer(b);
  expect(copperMarkup(v,b.stackup)).toContain("16 内层2");
  expect(layerMarkup(v,b)).not.toContain("5 顶层阻焊层");
  v.showEmpty=true;
  expect(layerMarkup(v,b)).toContain("5 顶层阻焊层");
  setLayerView(v,"all",16);
  expect(visible(v,"traces",16,"A")).toBe(true);
  expect(visible(v,"traces",15,"GND")).toBe(false);
  expect(visible(v,"pads",12)).toBe(true);
  setLayerView(v,"other");
  expect(layerVisible(v,15)).toBe(false);
  expect(layerVisible(v,14)).toBe(true);
  setLayerView(v,"copper");
  v.hiddenLayers.add(15);
  expect(layerVisible(v,15)).toBe(false);
  expect(layerVisible(v,16)).toBe(true);
  expect(layerVisible(v,14)).toBe(false);
});

it("过滤支持独立的显隐与可选、混合组状态，零对象禁用",()=>{
  const v=createViewer(four());
  toggleFilter(v,"independent",true);
  expect(v.locked.has("traces")).toBe(true);
  expect(visible(v,"traces",15)).toBe(true);
  toggleFilter(v,"pads");
  expect(filterState(v,"independent").shown).toBe("mixed");
  toggleFilter(v,"all");
  expect(v.hidden.size).toBe(0);
  toggleFilter(v,"contour");
  expect(visible(v,"fills",16)).toBe(false);
  expect(visible(v,"pads",15)).toBe(true);
  expect(filterMarkup(v)).toMatch(/data-eye="silk" disabled/);
  const empty=createViewer();
  toggleFilter(empty,"all");
  expect(filterMarkup(empty)).toMatch(/data-select="all"[^>]*disabled/);
});

it("只看网络按完整名称隔离，不保留其他铜箔、铺铜和无网对象，参考物可关闭",()=>{
  const v=createViewer(four());
  v.net="GND";
  for (const key of ["pads","vias","traces"]) {
    expect(visible(v,key,15,"GND")).toBe(true);
    for (const other of ["GND2","gnd","",undefined]) expect(visible(v,key,15,other)).toBe(false);
  }
  for (const key of ["pours","lines","fills","silk","components","texts","keepouts"])
    expect(visible(v,key,15,"GND")).toBe(false);
  expect(visible(v,"holes",12)).toBe(true);
  v.keepReference=false;
  expect(visible(v,"holes",12)).toBe(false);
  expect(visible(v,"outlines",11)).toBe(false);
  v.net="";
  expect(visible(v,"traces",16,"A")).toBe(true);
});
