import { projectTree, inspectPage } from "./projectTree.ts";
import { importProject } from "../parser/projectImporter.ts";
import { restoreDocumentState, restoreProjectDocumentStates, type DocumentState } from "./documentState.ts";
import { componentProperties, extractComponents } from "./componentExtractor.ts";
import { extractPadNets } from "./padNetExtractor.ts";
import { buildNetGraph } from "./netGraph.ts";
import { parseRecordId } from "./recordIdentity.ts";
import { estimateSize, previewPath } from "./previewPath.ts";

interface Geometry {
  layerId?: number; netName?: string; title?: string;
  name?:string;keepIsland?:boolean;locked?:boolean;pourType?:{pourType?:string;fineness?:number};order?:number;
  startX?: number; startY?: number; endX?: number; endY?: number; width?: number;
  path?: unknown[]; polyType?: string; regionType?: string;
  x?:number; y?:number; diameter?:number; innerDiameter?:number; holeDiameter?:number; viaDiameter?:number; viaHoleDiameter?:number;
  text?:string; key?:string; parentId?:string; value?:string; valueVisible?:boolean; fontSize?:number; angle?:number; origin?:string;
  centerX?: number; centerY?: number; plated?: boolean;
  padAngle?:number; relativeAngle?:number; padOffsetX?:number; padOffsetY?:number;
  mirror?:boolean;
  hole?: { width: number; height: number; holeType?:string; shape?:string };
  defaultPad?: { width: number; height: number; radius?:number; padType?:string; shape?:string; path?:unknown[] };
}

function stroke(type:string,p:Geometry) {
  if (type==="POLY") return p.path;
  return [p.startX,p.startY,...(type==="ARC" ? ["ARC",p.angle] : ["L"]),p.endX,p.endY];
}

function rings(raw:unknown) {
  if (!Array.isArray(raw) || !raw.length) return;
  const paths=(Array.isArray(raw[0]) ? raw : [raw]).map(previewPath);
  if (paths.every(path=>path?.closed)) return {d:paths.map(p=>p!.d).join(""),closed:true,
    bounds:paths.map(p=>[p!.left,p!.top,p!.right,p!.bottom])};
}

function geometry(doc: DocumentState, type: string) {
  const result = new Map<string, Geometry>();
  for (const r of doc.liveRecords.values()) {
    if (r.type === type && r.payload && typeof r.payload === "object")
      result.set(String(r.id), r.payload as Geometry);
  }
  return result;
}

// 封装坐标仅存一份，前端按实例变换。多层 FILL 是挖槽，不能作为焊盘或普通铜填充。
function silkPaths(doc: DocumentState) {
  const paths = [];
  const fp=doc.docType==="FOOTPRINT";
  for (const {type,payload} of doc.liveRecords.values()) {
    const p=payload as Geometry;
    if (!isLayer(p?.layerId)) continue;
    const layerId=p.layerId, ink=layerId===3 || layerId===4;
    if (!fp && (!ink && layerId!==48 && layerId!==49 || type==="FILL")) continue;
    if (!["POLY","LINE","ARC","FILL"].includes(type)) continue;
    const key=ink ? "silk" : type==="FILL" && layerId===12 ? "slots" :
      type==="FILL" && layerId<=10 ? "fills" : "components";
    const path=type==="FILL" ? rings(p.path) : previewPath(stroke(type,p));
    if (path) paths.push({...path,key,layerId,parentId:p.parentId,filled:type==="FILL",
      width:typeof p.width==="number" && p.width>0 && p.width<1000 ? p.width : 5});
  }
  return paths.sort((a,b)=>Number(b.layerId===48)-Number(a.layerId===48));
}

function placedLayer(id:number,back:boolean) {
  return back && id<=10 ? (id%2 ? id+1 : id-1) : id;
}

const isLayer = (id:unknown): id is number => typeof id==="number" && Number.isSafeInteger(id) && id>0;
const inner = (id:number) => id>=15 && id<=46;
const copper = (id?:number) => isLayer(id) && (id===1 || id===2 || inner(id));
const names:Record<number,string> = {
  1:"顶层",2:"底层",3:"顶层丝印层",4:"底层丝印层",5:"顶层阻焊层",6:"底层阻焊层",
  7:"顶层锡膏层",8:"底层锡膏层",9:"顶层装配层",10:"底层装配层",11:"板框层",
  12:"多层",13:"文档层",14:"机械层",48:"元件外形层",49:"元件标识层",50:"引脚焊接层",
  51:"引脚悬空层",52:"元件模型层",56:"钻孔图层",
};
const colors:Record<number,string> = {
  1:"#f04448",2:"#317bff",3:"#f6bd22",4:"#81c83c",5:"#ba56c7",6:"#9447dc",
  7:"#85929e",8:"#a44c56",9:"#26b797",10:"#6863cb",11:"#ec55d7",12:"#9fa8b6",
  13:"#849bc4",14:"#bb54bf",48:"#16b5ba",49:"#3acba3",50:"#c78787",51:"#ea87cc",56:"#996337",
};
const innerColors = ["#ee9024","#0ebc86","#ae70ed","#12b3db","#ec628f","#a0bc32"];
function describeLayer(id:number, original:string, count:number) {
  const group = id<=10 ? (id%2 ? "top":"bottom") : inner(id) ? "inner" :
    id>=48 && id<=52 ? "component":"other";
  const kind = copper(id) ? "copper" : id===3 || id===4 ? "silk" : id>=5 && id<=8 ? "mask" :
    id===11 ? "outline" : id===13 ? "doc" : [9,10,14,56].includes(id) ? "mech" :
    group==="component" ? "component":"other";
  return {id, name:names[id] || (inner(id) ? "内层"+(id-14) : original || "层 "+id),group,kind,
    color:colors[id] ?? (inner(id) ? innerColors[(id-15)%innerColors.length]! : "#8094ad"),
    count, copperOrder:null as number|null};
}

function layerInfo(board:DocumentState, counts:Map<number,number>) {
  const defined = new Map<number,string>();
  const physical = new Map<number,{z:number; thicknessMil?:number; material?:string}>();
  for (const r of board.liveRecords.values()) {
    if (r.type!=="LAYER" && r.type!=="LAYER_PHYS") continue;
    const p=r.payload as {layerId?:number; layerName?:string; name?:string; use?:boolean;
      thickness?:number; material?:string; zIndex?:number};
    const key=parseRecordId(r);
    const id=p?.layerId ?? (key.kind==="composite" ? key.parts[1] : Number(r.id));
    if (!p || !isLayer(id)) continue;
    if (r.type==="LAYER") {
      // 两层工程也预置了 32 条 use:false 的内层定义，只有实际图元可覆盖禁用标志。
      const name=p.layerName ?? p.name;
      if (p.use!==false || counts.has(id)) defined.set(id,typeof name==="string" ? name.trim() : "");
    } else if (Number.isFinite(p.zIndex)) {
      physical.set(id,{z:p.zIndex!,thicknessMil:Number.isFinite(p.thickness) && p.thickness!>0 ? p.thickness : undefined,
        material:typeof p.material==="string" ? p.material.trim() : undefined});
    }
  }
  const ids=new Set([...defined.keys(),...counts.keys()]);
  for (const id of physical.keys()) if (copper(id)) ids.add(id);
  const layers=[...ids].sort((a,b)=>a-b).map(id=>describeLayer(id,defined.get(id) ?? "",counts.get(id) ?? 0));
  const foils=layers.filter(l=>l.kind==="copper");
  const ordered=foils.every(l=>physical.has(l.id)) && new Set(foils.map(l=>physical.get(l.id)?.z)).size===foils.length;
  const rank=(id:number)=>ordered ? physical.get(id)!.z : id===2 ? Infinity : id;
  foils.sort((a,b)=>rank(a.id)-rank(b.id));
  const stackup:{id?:number; kind:"copper"|"dielectric"; name:string; color?:string; thicknessMil?:number}[]=[];
  let reference=!ordered;
  foils.forEach((l,i)=>{
    l.copperOrder=i+1;
    if (i) {
      const media=ordered ? [...physical].filter(([id,p])=>!ids.has(id) && p.z>rank(foils[i-1]!.id) && p.z<rank(l.id))
        .sort((a,b)=>a[1].z-b[1].z) : [];
      if (!media.length) {
        reference=true;
        stackup.push({kind:"dielectric",name:"FR-4 介质"});
      }
      for (const [,p] of media) stackup.push({kind:"dielectric",name:
        (p.material?.replace(/^FR4$/i,"FR-4") || "未指定")+" 介质",thicknessMil:p.thicknessMil});
    }
    stackup.push({id:l.id,kind:"copper",name:l.name,color:l.color,thicknessMil:physical.get(l.id)?.thicknessMil});
  });
  return {layers, stackup, stackupNote:reference ? "参考层叠顺序，未读取厂方叠层阻抗数据" : "工程层叠参数，未读取厂方叠层阻抗数据"};
}

function regions(board: DocumentState) {
  type Region={id:string;layerId:number;netName:string;d:string;bounds:number[][];managed?:boolean;rings?:unknown[]};
  const groups={pours:[] as Region[],fills:[] as Region[],keepouts:[] as Region[],
    constraints:[] as Region[],slots:[] as Region[]};
  for (const {type,id,payload} of board.liveRecords.values()) {
    const p=payload as Geometry;
    if (!isLayer(p?.layerId) || !p.path) continue;
    let key:keyof typeof groups;
    if (type==="POUR" && copper(p.layerId)) key="pours";
    else if (type==="FILL") key=p.layerId===12 ? "slots" : "fills";
    else if (type==="REGION" && p.regionType==="CONSTRAINT") key="constraints";
    else if (type==="REGION" && ["SLOT","CUTOUT","BOARD_CUTOUT"].includes(p.regionType ?? "") ||
      ["SLOT","CUTOUT","BOARD_CUTOUT"].includes(type)) key="slots";
    else if ((type==="REGION" && ["PROHIBIT","KEEP_OUT","KEEPOUT"].includes(p.regionType ?? "PROHIBIT")) ||
      ["KEEP_OUT","KEEPOUT","PROHIBITED_REGION"].includes(type)) key="keepouts";
    else continue;
    const path=rings(p.path);
    const managed=key==="pours" && p.name==="CG_GND_"+p.layerId && p.keepIsland===false && p.locked===false &&
      p.pourType?.pourType==="SOLID" && p.pourType.fineness===8 && p.width===.2 && p.order===0;
    if (path) groups[key].push({...path,id:String(id),layerId:p.layerId,netName:typeof p.netName==="string"?p.netName:"",
      ...(managed?{managed,rings:p.path}:{})});
  }
  return groups;
}

export function inspectBoard(board: DocumentState, documents: DocumentState[] = []) {
  const footprints = new Map(documents.filter(d => d.docType === "FOOTPRINT" && d.uuid)
    .map(d => [d.uuid, { title: geometry(d, "META").values().next().value?.title, pads: geometry(d, "PAD"), vias:geometry(d,"VIA"), silk:silkPaths(d) }]));
  // 跨工程导出会重新分配封装 UUID。以封装局部几何及焊盘编号识别同一封装。
  const footprintGeometry:Record<string,string>=Object.create(null);
  for (const [id,fp] of footprints) {
    const shapes=[...fp.pads.values(),...fp.vias.values()].map(g=>JSON.stringify([
      (g as Geometry & {num?:string}).num,g.layerId,g.centerX,g.centerY,g.padAngle,g.relativeAngle,
      g.padOffsetX,g.padOffsetY,g.defaultPad,g.hole,g.plated,g.viaDiameter,g.holeDiameter,
    ])).sort();
    if (shapes.length) footprintGeometry[id!]=JSON.stringify(shapes);
  }
  const instances = extractComponents(board);
  const devices=new Map(documents.filter(d=>d.docType==="DEVICE" && d.uuid).map(d=>[d.uuid,
    geometry(d,"META").values().next().value as {title?:string;attributes?:Record<string,unknown>}]));
  const ink=new Map<number,string>();
  for (const r of board.liveRecords.values()) {
    if (r.type!=="LAYER") continue;
    const p=r.payload as {layerId?:number;activeColor?:string};
    const key=parseRecordId(r);
    const id=p?.layerId ?? (key.kind==="composite" ? key.parts[1] : Number(r.id));
    if ((id===3 || id===4) && typeof p?.activeColor==="string" && /^#[\da-f]{6}$/i.test(p.activeColor)) ink.set(id,p.activeColor);
  }
  const components = instances.map(instance=>{
    const device=devices.get(String(instance.attrs.Device));
    const defaults=device?.attributes;
    instance.deviceName ??= device?.title;
    if (typeof defaults?.Footprint==="string") instance.footprint ??= defaults.Footprint;
    const {attrs,...c}=instance;
    const footprintName=footprints.get(c.footprint)?.title;
    const layer=c.layerId===1 ? 3 : c.layerId===2 ? 4 : 0;
    return {...c,footprintName,properties:componentProperties(instance,defaults,footprintName,ink.get(layer) ?? colors[layer])};
  });
  const byId = new Map(components.map(c => [c.id, c]));
  const independent = geometry(board, "PAD");
  let simplified = instances.some(c => /^(smd|smt)$/i.test(String(c.attrs["Mounting Type"] ?? c.attrs.PackageType ?? "")));
  for (const {type, payload} of board.liveRecords.values()) {
    const p = payload as { layerType?: string; use?: boolean; layerId?: number; layerCount?: number; smd?: boolean };
    if (p?.smd === true || Number(p?.layerCount) > 2 || (type === "LAYER" && p?.use !== false &&
        /INNER|INTERNAL|PLANE/i.test(p?.layerType ?? "")) ||
        (type === "LINE" && Number(p?.layerId) >= 15 && Number(p?.layerId) <= 46)) {
      simplified = true;
      break;
    }
  }
  const pads = extractPadNets(board, documents).map(p => {
    const c = p.componentId === null ? undefined : byId.get(p.componentId);
    const fp=footprints.get(c?.footprint);
    const via=fp?.vias.get(p.padElementId);
    const g = (p.componentId === null ? independent : fp?.pads)?.get(p.padElementId) ?? via;
    if (g && !g.hole?.width && (g.layerId === 1 || g.layerId === 2 || g.defaultPad)) simplified = true;
    if (!g || !Number.isFinite(g.centerX) || !Number.isFinite(g.centerY) ||
        (c && (!Number.isFinite(c.x) || !Number.isFinite(c.y)))) return p;
    const pad=g.defaultPad, back=c?.layerId===2, sign=back ? -1 : 1;
    const shape=pad?.padType ?? pad?.shape ?? "ROUND";
    const polygon=shape==="POLYGON" ? previewPath(pad?.path) : undefined;
    const width=polygon ? polygon.right-polygon.left : pad?.width ?? via?.viaDiameter;
    const height=polygon ? polygon.bottom-polygon.top : pad?.height ?? width;
    if (!width || !height || width<=0 || height<=0 || !Number.isFinite(width+height) ||
        !["RECT","OVAL","ROUND","ELLIPSE","POLYGON"].includes(shape) || (shape==="POLYGON" && !polygon)) return p;
    const angle=(c?.angle ?? 0)*Math.PI/180, u=g.centerX!*sign, v=g.centerY!;
    const drill=g.hole?.width ?? via?.holeDiameter;
    return {...p,x:(c?.x ?? 0)+u*Math.cos(angle)-v*Math.sin(angle),
      y:(c?.y ?? 0)+u*Math.sin(angle)+v*Math.cos(angle),
      shape,width,height,diameter:width,radius:pad?.radius,plated:g.plated,
      angle:(c?.angle ?? 0)+sign*(g.padAngle ?? 0),offsetX:sign*(g.padOffsetX ?? 0),offsetY:g.padOffsetY ?? 0,
      drill,holeHeight:g.hole?.height ?? drill,holeType:g.hole?.holeType ?? g.hole?.shape,
      holeAngle:sign*(g.relativeAngle ?? 0),footprintVia:via ? true : undefined,
      polygon:polygon && {...polygon,x:g.centerX!,y:g.centerY!,mirror:back,rotation:c?.angle ?? 0},
      layerId:placedLayer(g.layerId ?? (g.hole || via ? 12 : 1),back)};
  });
  const graph = buildNetGraph(instances, pads);
  const boardSilk = silkPaths(board);
  const explicit = new Set(boardSilk.map(s=>s.parentId));
  const padBounds = new Map<string,{left:number;right:number;top:number;bottom:number;count:number}>();
  for (const pad of pads) {
    if (!pad.componentId || !("x" in pad) || !Number.isFinite(pad.x) || !Number.isFinite(pad.y)) continue;
    const b=padBounds.get(pad.componentId) ?? {left:Infinity,right:-Infinity,top:Infinity,bottom:-Infinity,count:0};
    const a=pad.angle*Math.PI/180, cos=Math.abs(Math.cos(a)),sin=Math.abs(Math.sin(a));
    const dx=(cos*pad.width+sin*pad.height)/2,dy=(sin*pad.width+cos*pad.height)/2;
    b.left=Math.min(b.left,pad.x-dx); b.right=Math.max(b.right,pad.x+dx);
    b.top=Math.min(b.top,-pad.y-dy); b.bottom=Math.max(b.bottom,-pad.y+dy);
    b.count++;
    padBounds.set(pad.componentId,b);
  }
  // 复用封装本地路径，避免同一复杂封装在响应中展开数千次。
  const footprintSilk = Object.fromEntries([...footprints].map(([id,fp])=>[id,fp.silk]));
  const positionBoxes = [];
  for (const c of components) {
    if (explicit.has(c.id) || footprints.get(c.footprint)?.silk.some(p=>[48,13].includes(p.layerId) && p.key==="components" && !p.filled)) continue;
    const b=padBounds.get(c.id);
    if (b && b.count>=2) positionBoxes.push({componentId:c.id,...b,layerId:c.layerId});
  }
  // 保留声明但没有端点的网络，忽略空网络的哨兵记录。
  for (const record of board.liveRecords.values()) {
    if (record.type !== "NET") continue;
    const id = parseRecordId(record);
    const name = id.kind === "composite" ? id.parts[1] : undefined;
    if (typeof name === "string" && name.trim()) graph.nets[name] ??= [];
  }
  const holes = [...independent].filter(([, p]) => p.hole && p.hole.width>0 && Number.isFinite(p.centerX) && Number.isFinite(p.centerY) && !p.netName && p.plated !== true)
    .map(([id, p]) => ({ id, layerId:p.layerId ?? 12, x: p.centerX, y: p.centerY, width: p.hole!.width, height: p.hole!.height ?? p.hole!.width,angle:(p.padAngle ?? 0)+(p.relativeAngle ?? 0) }));
  for (const [id,p] of geometry(board,"HOLE")) {
    const width=p.width ?? p.diameter ?? p.hole?.width;
    if (width && width>0 && Number.isFinite(p.x ?? p.centerX) && Number.isFinite(p.y ?? p.centerY)) holes.push({id,layerId:p.layerId ?? 12,x:p.x ?? p.centerX,y:p.y ?? p.centerY,width,height:p.hole?.height ?? width,angle:p.angle ?? 0});
  }
  const traces = [], lines = [], outlines = [], outlinePaths = [];
  for (const r of board.liveRecords.values()) {
    if (r.type!=="LINE" && r.type!=="POLY" && r.type!=="ARC") continue;
    const p=r.payload as Geometry;
    if (!p) continue;
    const layerId=p.polyType==="BOARD_OUTLINE" ? 11 : p.layerId;
    if (!isLayer(layerId) || [3,4,48,49].includes(layerId)) continue;
    const {startX,startY,endX,endY,width,netName}=p;
    const raw=stroke(r.type,p);
    const path=previewPath(raw);
    if (layerId===11) {
      outlines.push(raw);
      outlinePaths.push(path);
    } else if (path) {
      const item={id:String(r.id),arc:r.type==="ARC" || undefined,layerId,startX,startY,endX,endY,width,netName:typeof netName==="string"?netName:"",...path};
      if (r.type==="LINE" && copper(layerId)) traces.push(item);
      else lines.push(item);
    }
  }
  const vias = [...geometry(board,"VIA")].map(([id,v])=>({
    id, layerId:v.layerId ?? 12, net:typeof v.netName==="string" ? v.netName : "", x:v.x ?? v.centerX, y:v.y ?? v.centerY,
    diameter:v.diameter ?? v.viaDiameter, drill:v.innerDiameter ?? v.holeDiameter ?? v.viaHoleDiameter ?? v.hole?.width,
  })).filter(v=>Number.isFinite(v.x) && Number.isFinite(v.y) && v.diameter && v.diameter>0);
  const silk = [], texts = [];
  for (const r of board.liveRecords.values()) {
    if (!["ATTR","STRING","TEXT"].includes(r.type)) continue;
    const a=r.payload as Geometry;
    if (!isLayer(a?.layerId) || !Number.isFinite(a.x) || !Number.isFinite(a.y)) continue;
    const value=a.text ?? (r.type!=="ATTR" || a.valueVisible ? a.value : undefined);
    if (typeof value!=="string" || !value.trim()) continue;
    const {parentId,x,y,angle,fontSize,layerId,origin}=a;
    const item={parentId,x,y,angle,fontSize,layerId,value,origin,mirror:a.mirror};
    if (parentId && byId.has(parentId) && (layerId===3 || layerId===4)) silk.push(item);
    else texts.push(item);
  }
  // 封装里也有独立的 STRING（如极性标识、文档层注释）。
  const annotations=new Map(documents.filter(d=>d.docType==="FOOTPRINT").map(d=>[d.uuid,
    [...geometry(d,"STRING").values(),...geometry(d,"TEXT").values()]]));
  for (const c of components) {
    if (c.x===undefined || c.y===undefined) continue;
    const a=(c.angle ?? 0)*Math.PI/180,back=c.layerId===2;
    for (const p of annotations.get(c.footprint) ?? []) {
      if (!isLayer(p.layerId) || !Number.isFinite(p.x) || !Number.isFinite(p.y) || typeof p.text!=="string" || !p.text.trim()) continue;
      const x=p.x!*(back?-1:1),y=p.y!,layerId=placedLayer(p.layerId,back);
      const item={layerId,parentId:c.id,x:c.x+x*Math.cos(a)-y*Math.sin(a),y:c.y+x*Math.sin(a)+y*Math.cos(a),
        angle:(c.angle ?? 0)+(back?-1:1)*(p.angle ?? 0),fontSize:p.fontSize,origin:p.origin,mirror:!!p.mirror!==back,value:p.text};
      if (layerId===3 || layerId===4) silk.push(item);
      else texts.push(item);
    }
  }
  const {pours,fills,keepouts,constraints,slots}=regions(board);
  for (const group of [traces,pours,fills,vias,lines]) for (const item of group) {
    const net="net" in item ? item.net : item.netName;
    if (net.trim()) graph.nets[net] ??= [];
  }
  graph.summary.netCount = Object.keys(graph.nets).length;
  const counts=new Map<number,number>();
  function count(id?:number,n=1) {
    if (isLayer(id) && n) counts.set(id,(counts.get(id) ?? 0)+n);
  }
  const holeIds=new Set(holes.map(h=>h.id));
  const contacts=pads.filter(p=>"layerId" in p && (p.componentId!==null || !holeIds.has(p.padElementId)));
  const embeddedVias=contacts.filter(p=>"footprintVia" in p && p.footprintVia).length;
  const placed=components.filter(c=>Number.isFinite(c.x) && Number.isFinite(c.y));
  const outlineCount=outlinePaths.filter(Boolean).length;
  const objectCounts={components:placed.length,silk:silk.length,traces:traces.length,pads:contacts.length-embeddedVias,
    vias:vias.length+embeddedVias,holes:holes.length,texts:texts.length,outlines:outlineCount,pours:pours.length,
    fills:fills.length,keepouts:keepouts.length,lines:lines.length,
    ...(constraints.length && {constraints:constraints.length}),...(slots.length && {slots:slots.length})};
  for (const group of [placed,contacts,vias,holes,traces,silk,texts,pours,fills,keepouts,constraints,slots,lines])
    for (const item of group) if ("layerId" in item) count(item.layerId);
  count(11,outlineCount);
  function artwork(paths:ReturnType<typeof silkPaths>,back=false) {
    for (const {key,layerId} of paths) {
      count(placedLayer(layerId,back));
      if (key==="silk" || key==="slots" || key==="fills") objectCounts[key]=(objectCounts[key] ?? 0)+1;
    }
  }
  artwork(boardSilk);
  for (const c of placed) artwork(footprints.get(c.footprint)?.silk ?? [],c.layerId===2);
  return { ...layerInfo(board,counts),objectCounts,vias, silk, texts, boardSilk, footprintSilk, positionBoxes,
    pours, fills, keepouts, constraints, slots, lines, outlinePaths,footprintGeometry,
    estimatedBoardMm:estimateSize(outlines), uuid: board.uuid, unit: "mil", components, pads, graph, holes, traces, outlines,
    previewHint: simplified ? "仅简化预览，超出 2 层直插范围" : undefined,
    kpi: { ...graph.summary, holeCount: holes.length, traceCount: traces.length } };
}

export type BoardSnapshot = ReturnType<typeof inspectBoard>;

export async function inspectSchematic(projectDir:string, schPageUuid?:string) {
  return {...inspectPage(await importProject(projectDir),schPageUuid),projectDir};
}

export async function inspectProject(projectDir: string, pcbUuid?: string) {
  const project = await importProject(projectDir,false,true);
  const tree=projectTree(project);
  const boards = project.pcbs.flatMap(file => file.documents.flatMap((doc, i) =>
    doc.docType === "PCB" ? [{ file, i, uuid: doc.uuid }] : []));
  if (!boards.length && (project.schematics.length || project.importLabel?.startsWith("V2"))) {
    const pages = project.schematics.flatMap(f=>restoreProjectDocumentStates(f).documents)
      .filter(d=>d.docType==="SCH_PAGE" || d.docType==="SCH");
    const snapshot = inspectBoard({docKey:"summary", liveRecords:new Map(), tombstones:[], duplicatesResolved:0,typeCounts:{}});
    for (const page of pages) {
      for (const {attrs,...c} of extractComponents(page,true)) {
        if (!/^Drawing-Symbol_/i.test(c.deviceName ?? ""))
          snapshot.components.push({...c,footprintName:typeof attrs.FootprintName==="string"?attrs.FootprintName:undefined,
            properties:componentProperties({...c,attrs,x:undefined,y:undefined})});
      }
      for (const record of page.liveRecords.values()) {
        const data = record.payload as Geometry;
        const id = parseRecordId(record);
        const net = data?.netName ?? (record.type==="NET" ? (record.payload as {name?:string})?.name : undefined) ?? (data?.key==="NET" ? data.value : undefined) ??
          (record.type==="NET" && id.kind==="composite" ? id.parts[1] : undefined);
        if (typeof net==="string" && net.trim()) snapshot.graph.nets[net] ??= [];
      }
    }
    Object.assign(snapshot.graph.summary,{componentCount:snapshot.components.length,netCount:Object.keys(snapshot.graph.nets).length});
    Object.assign(snapshot.kpi,snapshot.graph.summary);
    return {...snapshot,tree,name:project.index.name,source:project.schematics[0]?.filePath ?? project.indexPath,
      projectDir,pcbCount:0,pcbIndex:0,pcbUuids:[],readOnly:true,
      legacyDocuments: Array.isArray(project.index.legacyDocuments) ? project.index.legacyDocuments : [],
      previewHint:(project.importLabel ?? "原理图只读")+(pages.length ? " · 仅统计器件及显式网络名" : " · 仅工程元数据，请在专业版另存为 .epro2")};
  }
  if (!boards.length) throw new Error("未找到可预览的 PCB 设计文档。");
  const first=tree.boards.find(b=>b.uuid && b.pcbs.length)?.pcbs[0]?.uuid;
  pcbUuid ??= first;
  const selected = pcbUuid === undefined ? 0 : boards.findIndex(b => b.uuid === pcbUuid);
  if (selected < 0) throw new Error("未找到指定的 PCB 文档，请重新选择。");
  const { file, i } = boards[selected]!;
  const parent=tree.boards.find(b=>b.pcbs.some(p=>p.uuid===boards[selected]!.uuid));
  const documents=file.documents.filter((d,n)=>n===i || d.docType==="FOOTPRINT" || d.docType==="DEVICE")
    .map((d,n)=>restoreDocumentState(d,n));
  return { tree,boardName:parent?.title,documentName:parent?.pcbs.find(p=>p.uuid===boards[selected]!.uuid)?.title,name: project.index.name, source: file.filePath, projectDir,
    pcbCount: boards.length, pcbIndex: selected + 1, pcbUuids: boards.map(b => b.uuid),
    ...inspectBoard(documents.find(d=>d.docType==="PCB")!, documents), readOnly:!!project.importLabel,
    importLabel:project.importLabel };
}
