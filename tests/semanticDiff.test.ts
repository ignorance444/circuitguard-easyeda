import { expect, it } from "vitest";
import { inspectBoard, parseRecordLine, restoreDocumentState, semanticDiff } from "../src/index.ts";

function board(x = 3, net = "A", ref = "R1") {
  const record = (type:string, id:string, value:unknown) => parseRecordLine(
    JSON.stringify({type,id})+"||"+JSON.stringify(value)+"|");
  return inspectBoard(restoreDocumentState({docType:"PCB",records:[
    record("COMPONENT","r",{x,y:10,angle:0,layerId:1,attrs:{Designator:ref,Footprint:"fp"}}),
    record("PAD_NET",JSON.stringify(["PAD_NET","r","1","pad"]),{padNet:net}),
    record("PAD","hole",{centerX:x,centerY:0,hole:{width:10,height:10},plated:false}),
  ]},0));
}

it("允许未锁定位移和封装、旋转、图层变更", () => {
  const next = board(12);
  Object.assign(next.components[0]!, {y:7,angle:90,layerId:2,footprint:"new"});
  const result = semanticDiff(board(),next,{nets:["A"]});
  expect(result.blocked).toBe(false);
  expect(result.components[0]).toMatchObject({key:"R1",dx:9,dy:-3,fields:["x","y","footprint","angle","layerId"]});
  expect(result.nets).toEqual([]);
});

it("保留增删，捕获网络端点变更和锁冲突", () => {
  const result = semanticDiff(board(),board(9,"A","R2"),{designators:["R1"],holes:true,nets:["A"]});
  expect(result.blocked).toBe(true);
  expect(result.lockViolations).toEqual(["器件 R1","网络 A","安装孔 hole"]);
  expect(result.components.map(c=>c.kind)).toEqual(["removed","added"]);
  expect(result.nets[0]).toMatchObject({name:"A",kind:"changed"});
});

it("网络增删和无改动版本", () => {
  expect(semanticDiff(board(),board(3,"B")).nets.map(n=>n.kind)).toEqual(["removed","added"]);
  expect(semanticDiff(board(),board(),{holes:true,designators:["R1"],nets:["A"]}))
    .toMatchObject({components:[],nets:[],holes:[],blocked:false});
});

it("等价旋转角不会误触器件锁", () => {
  const a = board(), b = board();
  a.components[0]!.angle = 270;
  b.components[0]!.angle = -90;
  expect(semanticDiff(a,b,{designators:["R1"]})).toMatchObject({components:[],blocked:false});
});

it("只标记小于 0.001 mil 的纯位移，严格锁检查仍生效", () => {
  const tiny = board(3.0004);
  const diff = semanticDiff(board(),tiny,{designators:["R1"],holes:true});
  expect(diff.lockViolations).toEqual(["器件 R1","安装孔 hole"]);
  expect(diff.components[0]?.roundingOnly).toBe(true);
  expect(diff.holes[0]?.roundingOnly).toBe(true);
  tiny.components[0]!.angle = 90;
  tiny.holes[0]!.width++;
  expect(semanticDiff(board(),tiny)).toMatchObject({
    components:[{roundingOnly:false}],holes:[{roundingOnly:false}],
  });
  expect(semanticDiff(board(),board(3.001)).components[0]?.roundingOnly).toBe(false);
});
