import type { ParsedProject, EmbeddedDocument } from "../parser/types.ts";
import { restoreDocumentState } from "./documentState.ts";
import { extractComponents } from "./componentExtractor.ts";

interface Meta {
  title?:string; board?:string; schematic?:string; zIndex?:number;
  attributes?:Record<string,string>;
}
export function metadata(doc:EmbeddedDocument):Meta {
  // 只取最终 META，不为工程树复制数十万条图元。
  for (let i=doc.records.length-1;i>=0;i--) {
    const r=doc.records[i]!;
    if (r.type==="META") return (r.payload ?? {}) as Meta;
  }
  return {};
}

export function projectTree(project:ParsedProject) {
  const files=[...new Set([...project.pcbs,...project.schematics])];
  const docs=files.flatMap(f=>f.documents);
  const entries=docs.filter(d=>["BOARD","SCH","SCH_PAGE","PCB"].includes(d.docType!)).map(d=>{
    const m=metadata(d);
    return {type:d.docType!,uuid:d.uuid,title:String(m.title || d.uuid || d.docType),
      board:m.board,schematic:m.schematic,order:m.zIndex ?? 0};
  });
  type Entry=typeof entries[number];
  const boards=new Map<string,Entry & {schematics:(Entry & {pages:Entry[]})[];pcbs:Entry[]}>();
  function board(id="",entry?:Entry) {
    if (!boards.has(id)) boards.set(id,{type:"BOARD",uuid:id,title:id || "未分板",order:0,
      board:undefined,schematic:undefined,...entry,schematics:[],pcbs:[]});
    return boards.get(id)!;
  }
  for (const d of entries) if (d.type==="BOARD") board(d.uuid,d);
  const sch=new Map<string|undefined,Entry & {pages:Entry[]}>();
  for (const d of entries) {
    if (d.type==="PCB") board(d.board).pcbs.push(d);
    if (d.type==="SCH") {
      const node={...d,pages:[]};
      sch.set(d.uuid,node);
      board(d.board).schematics.push(node);
    }
  }
  const sort=(a:Entry,b:Entry)=>a.order-b.order || a.title.localeCompare(b.title,"zh-CN",{numeric:true});
  for (const d of entries.sort(sort)) if (d.type==="SCH_PAGE") {
    if (!sch.has(d.schematic)) {
      const node={...d,type:"SCH",uuid:d.schematic,title:d.schematic || "原理图",pages:[]};
      board(d.board).schematics.push(node);
      sch.set(d.schematic,node);
    }
    sch.get(d.schematic)!.pages.push(d);
  }
  return {name:project.index.name,boards:[...boards.values()].sort(sort)};
}

export interface Drawing {
  partId?:string; parentId?:string; lineGroup?:string; netName?:string;
  startX?:number;startY?:number;endX?:number;endY?:number;
  x?:number; y?:number; rotation?:number; isMirror?:boolean; key?:string;
  value?:string; valueVisible?:boolean; keyVisible?:boolean;
}

// 保留真实图元。WIRE/BUS 是组，不能把组内离散的 LINE 端点按记录顺序串起来。
export function inspectPage(project:ParsedProject,uuid?:string) {
  const files=[...new Set([...project.schematics,...project.pcbs])];
  const file=files.find(f=>f.documents.some(d=>d.docType==="SCH_PAGE" && (!uuid || d.uuid===uuid)));
  const doc=file?.documents.find(d=>d.docType==="SCH_PAGE" && (!uuid || d.uuid===uuid));
  if (!doc || !file) throw new Error("未找到指定的原理图图页。");
  const tree=projectTree(project);
  const parent=tree.boards.find(b=>b.schematics.some(s=>s.pages.some(p=>p.uuid===doc.uuid)));
  const docs=files.flatMap(f=>f.documents);
  const devices=new Map(docs.filter(d=>d.docType==="DEVICE").map(d=>[d.uuid,metadata(d)]));
  const footprints=new Map(docs.filter(d=>d.docType==="FOOTPRINT").map(d=>[d.uuid,metadata(d).title]));
  const symbols=new Map(docs.filter(d=>d.docType==="SYMBOL").map(d=>[d.uuid,d]));
  const state=restoreDocumentState(doc,0);
  const records=[...state.liveRecords.values()];
  const groups=new Map<string,string>(), names=new Map<string,string>();
  const nets:Record<string,never[]>=Object.create(null);
  for (const {type,id,payload} of records) {
    const p=payload as Drawing;
    if (type==="WIRE" || type==="BUS") groups.set(String(id),type);
    if (type==="ATTR" && p?.key==="NET" && p.parentId && p.value) names.set(p.parentId,String(p.value));
    if (p?.netName) names.set(String(id),p.netName);
  }
  const instances=extractComponents(state,true);
  const parts=new Map(records.filter(r=>r.type==="COMPONENT").map(r=>[String(r.id),r.payload as Drawing]));
  const templates=new Map<string,ReturnType<typeof drawing>>();
  function drawing(d:EmbeddedDocument) {
    return [...restoreDocumentState(d,0).liveRecords.values()].filter(r=>allowed.has(r.type))
      .map(r=>({type:r.type,data:r.payload as Drawing}));
  }
  const allowed=new Set(["RECT","POLY","CIRCLE","ELLIPSE","PIN","ARC","LINE","ATTR","TEXT","BUS","WIRE","JUNCTION"]);
  const components=[], placed=[];
  for (const {attrs,...c} of instances) {
    const p=parts.get(c.id)!;
    const device=devices.get(String(attrs.Device)), defaults=device?.attributes;
    const symbol=symbols.get(String(attrs.Symbol || defaults?.Symbol));
    const title=symbol && metadata(symbol).title;
    const net=attrs["Global Net Name"] || defaults?.["Global Net Name"];
    if (typeof net==="string" && net) names.set(c.id,net);
    if (symbol?.uuid && !templates.has(symbol.uuid)) templates.set(symbol.uuid,drawing(symbol));
    if (c.designator || c.uniqueId || (!net && !/^(Drawing-Symbol_|Ground-|Power-)/i.test(title ?? "")))
      components.push({...c,footprintName:footprints.get(String(c.footprint || defaults?.Footprint)),deviceName:c.deviceName || device?.title || title});
    placed.push({id:c.id,x:c.x,y:c.y,rotation:p.rotation,mirror:p.isMirror,part:p.partId,
      symbol:symbol?.uuid,net:names.get(c.id)});
    const field=String(attrs.Name).match(/^=\{(.+)\}$/)?.[1] ?? "Value";
    const value=String(attrs[field] || defaults?.[field] || "");
    if (value) parts.set(c.id,{...p,value});
  }
  // 仅在显式线段端点与同页电源标志重合且名称唯一时继承名称。
  const coordinate=(x?:number,y?:number)=>Number.isFinite(x) && Number.isFinite(y) ? x!.toFixed(5)+","+y!.toFixed(5) : "";
  const terminals=new Map<string,Set<string>>();
  for (const a of placed) if (a.net && coordinate(a.x,a.y)) {
    const key=coordinate(a.x,a.y);
    if (!terminals.has(key)) terminals.set(key,new Set());
    terminals.get(key)!.add(a.net);
  }
  const links=new Map<string,Set<string>>();
  for (const {type,payload} of records) {
    const p=payload as Drawing;
    if (type!=="LINE" || !p?.lineGroup || groups.get(p.lineGroup)!=="WIRE" || names.has(p.lineGroup)) continue;
    if (!links.has(p.lineGroup)) links.set(p.lineGroup,new Set());
    for (const key of [coordinate(p.startX,p.startY),coordinate(p.endX,p.endY)])
      for (const n of terminals.get(key) ?? []) links.get(p.lineGroup)!.add(n);
  }
  for (const [id,set] of links) if (set.size===1) names.set(id,[...set][0]!);
  const shapes=[];
  for (const {type,id,payload} of records) {
    if (!allowed.has(type)) continue;
    const p=payload as Drawing;
    if (!p || (type==="ATTR" && !p.valueVisible && !p.keyVisible)) continue;
    const owner=String(p.lineGroup || p.parentId || id);
    if (p.lineGroup && !groups.has(owner)) continue;
    const net=names.get(owner) || p.netName;
    const group=groups.get(owner);
    const value=typeof p.value==="string" && /^=\{.+\}$/.test(p.value) ? parts.get(owner)?.value : p.value;
    shapes.push({type,data:{...p,value},owner,group,net});
  }
  for (const net of names.values()) nets[net]=[];
  const summary={componentCount:components.length,netCount:Object.keys(nets).length};
  return {tree,name:tree.name,source:file.filePath,schPageUuid:doc.uuid,boardName:parent?.title,
    documentName:metadata(doc).title,readOnly:true,pcbCount:0,components,graph:{nets,summary},kpi:summary,
    schematic:{shapes,placed,templates:Object.fromEntries(templates)},previewHint:"只读原理图 · 按图页显式网络标注高亮"};
}
