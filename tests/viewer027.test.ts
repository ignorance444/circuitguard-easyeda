import { expect, it } from "vitest";
import { parseDocumentFile } from "../src/parser/recordParser.ts";
import { restoreProjectDocumentStates } from "../src/semantic/documentState.ts";
import { inspectBoard } from "../src/semantic/inspectBoard.ts";
import { inspectPage, projectTree } from "../src/semantic/projectTree.ts";
import { createViewer, filterState, toggleFilter, visible } from "../public/viewer.js";
import { spatialIndex } from "../public/canvas.js";

const row=(type:string,id:string,data:unknown)=>JSON.stringify({type,id})+"||"+JSON.stringify(data)+"|\n";
const doc=(type:string,uuid:string,meta={})=>row("DOCHEAD",uuid,{docType:type,uuid})+row("META","META",meta);
function snapshot(raw:string) {
  const {documents}=restoreProjectDocumentStates(parseDocumentFile(raw,"test.epru"));
  return inspectBoard(documents.find(d=>d.docType==="PCB")!,documents);
}

it("用 board 与 schematic UUID 关联双板同名图页，不跨组补线",()=>{
  const file=parseDocumentFile(["K","F"].map(b=>doc("SCH_PAGE","p"+b,{schematic:"s"+b,title:"通用"})+
    row("WIRE","w",{})+row("ATTR","label",{key:"NET",value:b,parentId:"w"})+
    row("LINE","l",{lineGroup:"w",startX:1,startY:2,endX:5,endY:2})+
    doc("BOARD",b,{title:b})+doc("PCB","pcb"+b,{board:b})+doc("SCH","s"+b,{board:b})).join(""),"test.epru");
  const project={pcbs:[file],schematics:[file],indexPath:"test",index:{format:"folder" as const,name:"双板"}};
  const tree=projectTree(project);
  expect(tree.boards).toHaveLength(2);
  expect(tree.boards[0]).toMatchObject({uuid:"F",pcbs:[{uuid:"pcbF"}],schematics:[{pages:[{uuid:"pF"}]}]});
  const page=inspectPage(project,"pK");
  expect(page.schematic.shapes.filter(p=>p.type==="LINE")).toMatchObject([{net:"K",owner:"w"}]);
  expect(page.graph.nets).toEqual({K:[]});
  expect(()=>inspectPage(project,"pcbF")).toThrow("图页");
});

it("圆角 R 按角度旋转，显式 ARC 按圆弧极点计入板框",()=>{
  const pcb=doc("PCB","b");
  const b=snapshot(pcb+row("POLY","r",{polyType:"BOARD_OUTLINE",path:["R",0,0,200,100,180,20]}));
  expect(b.objectCounts.outlines).toBe(1);
  expect(b.outlinePaths[0]?.d.match(/A/g)).toHaveLength(4);
  expect(b.outlinePaths[0]?.closed).toBe(true);
  expect(b.estimatedBoardMm).toEqual({width:5.08,height:2.54});
  const arc=snapshot(pcb+row("POLY","a",{layerId:11,path:[0,0,"ARC",180,100,0,"L",0,0]}));
  expect(arc.objectCounts.outlines).toBe(1);
  expect(arc.outlinePaths[0]?.bottom).toBeCloseTo(50);
});

it("镜像、旋转、槽孔与多边形焊盘保留真实形状，孤立网表项不生成几何",()=>{
  const pads=["RECT","OVAL","ROUND","POLYGON"].map((padType,i)=>row("PAD","p"+i,{
    centerX:10,centerY:0,layerId:1,num:String(i),padAngle:30,relativeAngle:90,plated:true,
    hole:{holeType:"SLOT",width:6,height:2},defaultPad:{padType,width:18,height:10,path:[0,0,"L",2,0,0,1,0,0]}}));
  const b=snapshot(doc("FOOTPRINT","f")+pads.join("")+doc("PCB","b")+
    row("COMPONENT","c",{x:100,y:100,angle:90,layerId:2,attrs:{Footprint:"f"}})+
    row("PAD_NET",JSON.stringify(["PAD_NET","gone","1","p"]),{padNet:"A"}));
  expect(b.pads.slice(1).map(p=>"shape" in p && p.shape)).toEqual(["RECT","OVAL","ROUND","POLYGON"]);
  expect(b.pads[1]).toMatchObject({angle:60,layerId:2,width:18,height:10,y:90,drill:6,holeHeight:2,holeAngle:-90});
  expect(b.objectCounts.pads).toBe(4);
  expect(b.kpi.padCount).toBe(5);
});

it("板级与封装挖槽独立统计，锁定与显隐互不干扰",()=>{
  const path=[["CIRCLE",0,0,10]];
  const b=snapshot(doc("FOOTPRINT","f")+row("FILL","s",{layerId:12,path})+doc("PCB","b")+
    row("COMPONENT","c",{x:0,y:0,layerId:1,attrs:{Footprint:"f"}})+row("FILL","a",{layerId:12,path})+
    row("REGION","r",{layerId:1,regionType:"CONSTRAINT",path})+row("REGION","k",{layerId:1,regionType:"PROHIBIT",path}));
  expect(b.objectCounts).toMatchObject({slots:2,constraints:1,keepouts:1,fills:0});
  const v=createViewer(b);
  toggleFilter(v,"contour");toggleFilter(v,"slots");
  expect(filterState(v,"contour").shown).toBe("mixed");
  toggleFilter(v,"slots",true);
  expect(v.locked.has("slots")).toBe(true);
  expect(visible(v,"slots",12)).toBe(true);
  expect(visible(v,"constraints",1)).toBe(false);
});

it("四万条导线空间索引命中末端、负坐标和跨桶长线，不截断或重复",()=>{
  const start=performance.now();
  const items=Array.from({length:40000},(_,i)=>({left:i-100,top:0,right:i-99,bottom:1}));
  items.push({left:-1000,top:0,right:50000,bottom:1});
  const query=spatialIndex(items,25);
  for (const x of [-99.5,17000.5,39899.5])
    expect(query({left:x,right:x,top:0,bottom:0})).toEqual([items[Math.floor(x)+100],items.at(-1)]);
  expect(performance.now()-start).toBeLessThan(3000);
});
