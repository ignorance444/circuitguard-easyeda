// npm run build 后执行 node scripts/inspect-viewer027.mjs <工程路径>
import { inspectBoard } from "../dist/semantic/inspectBoard.js";
import { importProject } from "../dist/parser/projectImporter.js";
import { restoreDocumentState } from "../dist/semantic/documentState.js";
import { extractComponents } from "../dist/semantic/componentExtractor.js";

const project = await importProject(process.argv[2]);
const docs = [...new Set([...project.pcbs,...project.schematics])].flatMap(f=>f.documents.map((d,i)=>restoreDocumentState(d,i)));
const records = d => [...d.liveRecords.values()];
const sample = p => JSON.stringify(p)?.slice(0,550);
const meta = d => records(d).find(r=>r.type==="META")?.payload;
console.log(project.index.name,Object.keys(project.index),sample(project.index.profile));
for (const d of docs.filter(d=>["BOARD","SCH","SCH_PAGE","PCB"].includes(d.docType))) {
  console.log(d.docType,d.uuid,sample(meta(d)),JSON.stringify(d.typeCounts));
  if (d.docType!=="PCB") continue;
  const footprints = new Map(docs.filter(f=>f.docType==="FOOTPRINT").map(f=>[f.uuid,f]));
  const counts = new Map(), examples = new Map();
  function add(doc,prefix) {
    for (const {type,payload:p} of records(doc)) {
      if (!/^(LINE|POLY|ARC|PAD|POUR|FILL|.*REGION.*|.*SLOT.*|.*HOLE.*|STRING|TEXT|VIA|KEEP.*|.*CONSTRAINT.*|.*CUT.*)$/.test(type)) continue;
      const key=[prefix+type,p.layerId,p.polyType,p.regionType,p.defaultPad?.padType??p.defaultPad?.shape,p.hole?.holeType??p.hole?.shape,p.plated].filter(x=>x!=null).join("/");
      counts.set(key,(counts.get(key)??0)+1);
      if (!examples.has(key)) examples.set(key,p);
    }
  }
  add(d,"");
  for (const c of extractComponents(d)) if (footprints.has(c.footprint)) add(footprints.get(c.footprint),"FP.");
  for (const [key,n] of counts) console.log(key,n,sample(examples.get(key)));
  const b=inspectBoard(d,docs);
  console.log("对象",b.objectCounts);
  const shapes={}, owners=new Set(b.components.map(c=>c.id));
  const active=new Map(b.pads.filter(p=>p.shape).map(p=>[JSON.stringify([p.componentId,p.padNumber]),p]));
  for (const p of b.pads) {
    const key=JSON.stringify([p.componentId,p.padNumber]);
    const shape=p.footprintVia ? "封装内 VIA" : p.shape ?? (!owners.has(p.componentId) ? "无元件" :
      !active.has(key) ? "无几何" : active.get(key).net===p.net ? "同号旧 ID" : "同号不同网络");
    shapes[shape]=(shapes[shape] ?? 0)+1;
  }
  console.log("焊盘记录",b.pads.length,shapes);
}
