import { expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { createViewer, layerVisible, setLayerView, visible } from "../public/viewer.js";
import { cliIndicator } from "../public/studioStatus.js";
import type { LibraryDevice } from "../src/cli/libraryLookup.ts";
import { inspectSchematic } from "../src/semantic/inspectBoard.ts";
import { buildProject } from "../src/toolkit/eprj3Toolkit.ts";
import { mcuStarter } from "../src/toolkit/mcuStarterBuilder.ts";
import { standardIds } from "../src/toolkit/standardPower.ts";
import classic from "./fixtures/task035-C2973652.json";
import standard from "./fixtures/task036.json";
import pico from "./fixtures/task037-C2961140.json";

it.each([0,1,2,15])("铜箔视图保留参考板框并尊重显式隐藏，独显层 %i",solo=>{
  const view=createViewer({layers:[{id:15,kind:"copper"}]});
  const select=()=>setLayerView(view,solo?"all":"copper",solo);
  select();
  expect(layerVisible(view,11,"outlines")).toBe(true);
  expect(visible(view,"outlines",11)).toBe(true);
  expect(visible(view,"lines",11)).toBe(false);
  view.net="GND";
  expect(visible(view,"outlines",11)).toBe(true);
  view.keepReference=false;
  expect(visible(view,"outlines",11)).toBe(false);
  view.net="";
  view.hiddenLayers.add(11);
  select();
  expect(visible(view,"outlines",11)).toBe(false);
  view.hiddenLayers.clear();
  view.hidden.add("outlines");
  expect(visible(view,"outlines",11)).toBe(false);
  view.hidden.clear();
  setLayerView(view,"all",3);
  expect(visible(view,"outlines",11)).toBe(false);
});

it("断开桥接、版本不符、超时和已连接但降级分别提示",()=>{
  const info={found:true,connected:false,status:"degraded",versionMatch:null};
  expect(cliIndicator(info)).toMatchObject({detail:"桥接未连接",css:"offline",
    title:"已找到嘉立创 EDA CLI，但客户端桥接未连接；打开嘉立创 EDA 后点击重新检测可启用官方查库与 DRC。离线预览和本地检查仍可用。"});
  expect(cliIndicator({...info,connected:true}).detail).toBe("部分可用");
  expect(cliIndicator({...info,versionMatch:false}).detail).toBe("版本不符");
  expect(cliIndicator({...info,status:"timeout"}).detail).toBe("超时");
});

// JLCEDA Pro 4.1.140 真实几何，C2961140 与任务 036 的夹具使用相同的列顺序。
const devices=[...standard,classic,pico].map(({metadata,pins,pads})=>({
  ...metadata,
  symbol:{unit:"10mil",pins:pins.map(([pinNumber,pinName,direction,x,y,length,rotation])=>
    ({pinNumber,pinName,direction,x,y,length,rotation}))},
  footprint:{unit:"mil",pads:pads.map(([padNumber,x,y,width,height,rotation,shape,layerIds,holeDiameter,holeType,slotSize,polygon])=>
    ({padNumber,x,y,width,height,rotation,shape,layerIds,holeDiameter,holeType,slotSize,polygon,plated:true}))},
})) as LibraryDevice[];
const get=(id:string)=>devices.find(d=>d.supplierId===id)!;
const titles=["1. USB Type-C 供电与保护","2. 5V 转 3.3V 稳压与电源指示","3. 主控核心与去耦",
  "4. 复位与下载按键","5. 调试与扩展接口"];
const groups=[/^(USB1|R_CC[12]|D1)$/, /^(U_REG|C_(IN|OUT)[12]|R_PWR|LED_PWR)$/, /^(U1|C_MCU\d*)$/,
  /^(SW_|[RC]_(EN|NRST|BOOT))/, /^(J_|R_PC13|LED_PC13)/];

it.each(["C3013945","C2973652","C8734","C2961140"])("%s 回读五个虚线框、标题和互不重叠的器件",async id=>{
  const root=await mkdtemp(resolve(".task037-"));
  try {
    const starter=mcuStarter(get(id),{width:3150,height:1969,layers:2},standardIds.map(get));
    const {projectDir}=await buildProject(starter,undefined,root);
    const {schematic,components,readOnly}=await inspectSchematic(projectDir);
    expect(readOnly).toBe(true);
    const frames=schematic.shapes.filter(s=>s.type==="RECT").map(s=>s.data as
      {dotX1:number;dotY1:number;dotX2:number;dotY2:number});
    const texts=schematic.shapes.filter(s=>s.type==="TEXT").map(s=>s.data);
    expect(frames).toHaveLength(5);
    for (const [i,f] of frames.entries()) {
      expect(f).toMatchObject({strokeStyle:"SHORT_DASH",fillStyle:"NONE"});
      expect(texts.find(t=>t.value===titles[i])).toMatchObject({x:f.dotX1+10,y:f.dotY2-20,strikeout:false});
      expect(f.dotX2).toBeLessThanOrEqual(1110);
      expect(f.dotY2).toBeLessThanOrEqual(885);
      expect(frames.slice(0,i).every(b=>b.dotX2<f.dotX1 || f.dotX2<b.dotX1 ||
        b.dotY2<f.dotY1 || f.dotY2<b.dotY1)).toBe(true);
    }
    expect(components).toHaveLength(starter.expected.length);
    const boxes:{left:number;right:number;top:number;bottom:number}[]=[];
    for(const c of components){
      const f=frames[groups.findIndex(g=>g.test(c.designator!))]!;
      const p=schematic.placed.find(a=>a.id===c.id)!;
      const pins=schematic.templates[p.symbol!]!.filter(t=>t.type==="PIN");
      const xs=pins.map(t=>p.x!+t.data.x!),ys=pins.map(t=>p.y!+t.data.y!);
      const left=Math.min(...xs)-25,right=Math.max(...xs)+25,top=Math.max(...ys)+20,bottom=Math.min(...ys)-20;
      expect(left>=f.dotX1 && right<=f.dotX2 && bottom>=f.dotY1 && top<=f.dotY2-30,c.designator).toBe(true);
      expect(boxes.every(b=>right<b.left || left>b.right || top<b.bottom || bottom>b.top),c.designator).toBe(true);
      boxes.push({left,right,top,bottom});
    }
    if(id==="C2961140") expect(texts.filter(t=>t.value?.includes("未配置"))).toHaveLength(2);
  } finally {await rm(root,{recursive:true,force:true});}
},30000);
