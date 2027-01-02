import {dirname,join} from "node:path";
import {lstat,readFile} from "node:fs/promises";
import {inspectProject} from "../semantic/inspectBoard.ts";
import {projectPath} from "../parser/projectImporter.ts";
import {semanticDiff} from "./semanticDiff.ts";

export async function previousProject(dir:string){
  const file=join(dirname(dir),"board-meta.json");
  const stat=await lstat(file).catch(()=>undefined);
  if(!stat?.isFile() || stat.size>65536)return;
  const meta=await readFile(file,"utf8").then(s=>JSON.parse(s)).catch(()=>undefined);
  if(typeof meta?.parentDir==="string")return meta.parentDir;
  // 允许演示包在解压后按同级目录找到前一版。
  if(typeof meta?.parentFolder==="string" && /^[\w-]+$/.test(meta.parentFolder))
    return join(dirname(dirname(dir)),meta.parentFolder,"project");
}

type Snapshot=Awaited<ReturnType<typeof inspectProject>>;
function geometry(b:Snapshot){
  const outline=b.outlines[0];
  if(b.pcbCount!==1 || b.outlines.length!==1 || !Array.isArray(outline) || outline[0]!=="R" ||
    outline[1]!==0 || outline[2]!==outline[4] || !Number.isFinite(outline[3]) || !Number.isFinite(outline[4]) ||
    outline[5] || outline[6] || b.traces.some(t=>t.arc) || b.lines.some(l=>l.netName) || b.stackup.filter(l=>l.kind==="copper").length!==2)
    throw Error("请选择两份双层矩形单板工程，曲线走线暂不支持图形对比。");
  const refs=new Map(b.components.map(c=>[c.id,c.designator]));
  return {name:b.name,width:Number(outline[3]),height:Number(outline[4]),size:b.estimatedBoardMm,
    parts:b.components.map(c=>({ref:c.designator,x:c.x,y:c.y,code:c.properties.key.supplierId,value:c.properties.key.value})),
    pads:b.pads.flatMap(p=>"x" in p?[{ref:refs.get(p.componentId??""),x:p.x,y:p.y,w:p.width,h:p.height,net:p.net,
      angle:p.angle,shape:p.shape,layer:p.layerId,drill:p.drill,num:p.padNumber}]:[]),
    routes:[
      ...b.traces.map(t=>({kind:"track",layer:t.layerId,net:t.netName,width:t.width,
        points:[[t.startX,t.startY],[t.endX,t.endY]].sort(),changed:false})),
      ...b.vias.map(v=>({kind:"via",layer:12,net:v.net,width:v.diameter,drill:v.drill,points:[[v.x,v.y]],changed:false}))
    ],pours:b.pours.map(p=>({layer:p.layerId,net:p.netName}))};
}

export function visualDiff(before:Snapshot,after:Snapshot) {
  const a=geometry(before),b=geometry(after);
  // 无向线段按几何和图层逐条抵消，忽略重建后的图元 ID，并保留重复段的计数。
  const matched=new Map<string,typeof a.routes>();
  for(const item of a.routes){
    const key=JSON.stringify(item);
    const group=matched.get(key)??[];
    group.push(item);matched.set(key,group);
  }
  for(const item of b.routes)if(!matched.get(JSON.stringify(item))?.pop())item.changed=true;
  for(const group of matched.values())for(const item of group)item.changed=true;
  const d=semanticDiff(before,after);
  const info=(c?:Snapshot["components"][number])=>c && ({code:c.properties.key.supplierId,value:c.properties.key.value,
    x:c.x,y:c.y,angle:c.angle,package:c.footprintName});
  const counts=(side:typeof a,net:string)=>{
    const items=side.routes.filter(r=>r.changed && r.net===net);
    return {tracks:items.filter(r=>r.kind==="track").length,vias:items.filter(r=>r.kind==="via").length};
  };
  return {before:a,after:b,outlineChanged:d.outlineChanged,
    changes:d.components.map(c=>({ref:c.key,kind:c.kind,fields:c.fields,from:info(c.from),to:info(c.to)})),
    nets:[...new Set([...d.routing,...d.nets.map(n=>n.name)])].sort().map(net=>({
      net,from:counts(a,net),to:counts(b,net),pins:d.nets.some(n=>n.name===net),routing:d.routing.includes(net)
    }))};
}
export async function compareProject(input:unknown,base:unknown){
  const after=await projectPath(input);
  const previous=base||await previousProject(after);
  if(!previous)throw Error("尚未关联上一版。请填入基准工程目录或 .eprj3 索引的完整路径。");
  const before=await projectPath(previous);
  if(before===after)throw Error("请选择与当前工程不同的基准版本。");
  const [a,b]=await Promise.all([inspectProject(before),inspectProject(after)]);
  return {...visualDiff(a,b),base:before};
}
