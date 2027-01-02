import { inspectProject } from "../semantic/inspectBoard.ts";
import type { LibraryDevice } from "../cli/libraryLookup.ts";
import type { runDrcOnTempCopy, runFormatAudit } from "../cli/drcRunner.ts";
import { calcTraceWidth } from "./pcbCalculators.ts";
import { designRules } from "./designRules.ts";

// 复用本轮生成和副本验收证据，不重跑同步，不把未执行的项目计入通过数。
interface ReviewSpec {
  copperOz?:number; currents?:Record<string,number>; devices?:LibraryDevice[];
  local?:{audit:{ok:boolean};erc:{errors:unknown[]};pads:{errors:unknown[]};
    drc:{mode:string;errors:number};warningCount:number};
  format?:Awaited<ReturnType<typeof runFormatAudit>>; formatError?:string;
  official?:Awaited<ReturnType<typeof runDrcOnTempCopy>>; officialError?:string;
}
type Item={title:string;status:"pass"|"warn"|"fail"|"unknown";detail:string};
type Group={source:string;method:string;items:Item[]};
const mm=(mil:number)=>(mil*.0254).toFixed(2)+" mm";

export async function runQualityReview(projectDir:string,spec:ReviewSpec={}) {
  const board=await inspectProject(projectDir);
  const {components,traces}=board;
  const pads=board.pads.filter(p=>"width" in p);
  const groups:Group[]=[];
  const tools:string[]=[];
  function group(source:string,method:string) {
    const items:Item[]=[];
    groups.push({source,method,items});
    return (title:string,status:Item["status"],detail:string)=>items.push({title,status,detail});
  }
  const local=group("easyeda/easyeda-eprj3-skill","MIT · 构建脚本与本地检查");
  const evidence=spec.local;
  if (evidence) {
    tools.push("easyeda/easyeda-eprj3-skill");
    const {audit,erc,drc,pads,warningCount}=evidence;
    const errors=erc.errors.length+drc.errors+pads.errors.length;
    local(".eprj3 网表、ERC、DRC、焊盘",!audit.ok || errors || drc.mode!=="routed" ? "fail" : warningCount ? "warn":"pass",
      "网表"+(audit.ok?"一致":"不一致")+"，"+errors+" 错误，"+warningCount+" 警告");
  } else local("构建与本地检查","unknown","未提供本轮报告");
  local("PCB 回读",board.pcbCount===1 && pads.length && traces.length ? "pass":"warn",
    components.length+" 个器件，"+pads.length+" 个定位焊盘，"+traces.length+" 段走线");

  const copperOz=spec.copperOz ?? 1;
  const power=group("hyl64/jlcmcp","MIT · IPC-2221 移植公式，"+copperOz+" oz，外层温升 10 °C");
  const rails=Object.keys(board.graph.nets).filter(n=>/^\+?(?:5V|3V3|3\.3V|VCC|VDD|VBUS)$/i.test(n));
  const amps=(net:string)=>spec.currents?.[net] ?? (/5V|VBUS/i.test(net)?1:.5);
  if (rails.length) tools.push("hyl64/jlcmcp");
  else power("电源线宽","unknown","未识别电源网络");
  for (const net of rails) {
    const current=amps(net);
    const min=calcTraceWidth({current,copperOz,tempRise:10}).mil;
    const widths=traces.filter(t=>t.netName===net && (t.layerId===1 || t.layerId===2)).map(t=>t.width);
    const width=widths.reduce<number>((a,b)=>Math.min(a,b ?? NaN),Infinity);
    const measured=Number.isFinite(width) && width>0;
    power(net+" 线宽",!measured?"unknown":width>=min?"pass":"fail",
      (spec.currents?.[net]===undefined?"假设 ":"目标 ")+current+" A，需 "+min+" mil，"+
      (measured?"最窄 "+width+" mil":"无可核对外层线段"));
  }

  tools.push("daishuge/pcb-skill","aklofas/kicad-happy");
  const dfm=group("daishuge/pcb-skill","MIT · 依据制造与装配建议实现 DFM 初筛");
  const findings=designRules(board);
  const rect=board.outlines.length===1 && board.outlines[0];
  if (rect && rect[0]==="R") {
    const [,left,top,w,h]=rect.map(Number);
    function edge(x:number,y:number,rx:number,ry:number) {
      return Math.min(x-left!-rx,left!+w!-x-rx,top!-y-ry,y-top!+h!-ry);
    }
    let gap=Infinity, hole=Infinity, slots=0;
    for (const t of traces) {
      const clearance=Math.min(-t.bottom-(top!-h!),top!+t.top,t.left-left!,left!+w!-t.right);
      gap=Math.min(gap,clearance-(t.width ?? 0)/2);
    }
    for (const p of pads) {
      const a=p.angle*Math.PI/180, c=Math.abs(Math.cos(a)),s=Math.abs(Math.sin(a));
      gap=Math.min(gap,edge(p.x,p.y,(p.width*c+p.height*s)/2,(p.width*s+p.height*c)/2));
      if (p.holeType==="SLOT" && p.drill) {
        slots++;
        const radius=Math.max(p.drill,p.holeHeight ?? 0)/2;
        hole=Math.min(hole,edge(p.x,p.y,radius,radius));
      }
    }
    for (const p of board.holes) {
      const r=Math.max(p.width,p.height)/2;
      if (p.x!==undefined && p.y!==undefined) hole=Math.min(hole,edge(p.x,p.y,r,r));
    }
    dfm("板边净距",!Number.isFinite(gap)?"unknown":gap<10?"warn":"pass",
      Number.isFinite(gap)?"焊盘包围盒与线段至板边约 "+mm(gap)+"，筛查阈值 10 mil":"几何缺失");
    dfm("安装孔 / 槽孔",!Number.isFinite(hole) || board.slots.length?"unknown":hole*.0254<1?"warn":"pass",
      board.holes.length+" 孔、"+slots+" 槽焊盘"+(Number.isFinite(hole)?"，孔壁距边保守估算 "+mm(hole)+"，建议 ≥ 1 mm":"")+
      (board.slots.length?"，另有板内开槽待复核":""));
  } else dfm("板边与孔壁","unknown","非单一矩形外框");
  const tight=components.filter(c=>/BGA|QFN|0201|0402|USB/i.test(c.footprintName ?? "") ||
    pads.some(p=>p.componentId===c.id && Math.min(p.width,p.height)<16));
  dfm("手焊",tight.length?"warn":"pass",tight.length ? "小焊盘或密脚封装 "+tight.map(c=>c.designator).join("、"):"未命中细间距规则");
  const ink=findings.filter(f=>f.title.includes("丝印"));
  const silk=board.silk.length+board.texts.filter(t=>t.layerId===3 || t.layerId===4).length;
  dfm("丝印锚点",!silk?"unknown":ink.length?"warn":"pass",silk+" 处文字，"+(ink[0]?.detail ?? "未发现锚点压盘，仍需核对字形"));
  let web=Infinity;
  const smd=pads.filter(p=>!p.drill && p.shape==="RECT");
  for (const [i,a] of smd.entries()) for (const b of smd.slice(i+1)) {
    if (a.layerId!==b.layerId || a.angle%90 || b.angle%90) continue;
    const dx=Math.abs(a.x-b.x)-((a.angle%180?a.height:a.width)+(b.angle%180?b.height:b.width))/2;
    const dy=Math.abs(a.y-b.y)-((a.angle%180?a.width:a.height)+(b.angle%180?b.width:b.height))/2;
    web=Math.min(web,Math.hypot(Math.max(dx,0),Math.max(dy,0)));
  }
  dfm("阻焊桥","unknown",Number.isFinite(web)?"矩形贴片焊盘最小铜间隙 "+mm(web)+"，需核对开窗扩展":"缺少可比焊盘");

  const hw=group("aklofas/kicad-happy","MIT · 依据布局审查建议实现电源与装配检查");
  const nets=(id:string)=>pads.filter(p=>p.componentId===id).map(p=>p.net);
  const mcu=components.find(c=>c.designator==="U1");
  if (mcu) {
    const feeds=pads.filter(p=>p.componentId===mcu.id && rails.includes(p.net ?? ""));
    const caps=components.filter(c=>/^C[\d_]/.test(c.designator ?? "") && nets(c.id).includes("GND"));
    const distances=caps.map(c=>{
      let d=Infinity;
      for (const a of feeds) for (const b of pads) if (b.componentId===c.id && b.net===a.net)
        d=Math.min(d,Math.hypot(a.x-b.x,a.y-b.y));
      return {ref:c.designator,d};
    }).filter(c=>Number.isFinite(c.d)).sort((a,b)=>a.d-b.d);
    const near=distances.filter(c=>c.d*.0254<=5);
    hw("U1 去耦",!feeds.length?"unknown":near.length<feeds.length?"warn":"pass",
      feeds.length+" 个供电脚，5 mm 内同网对地电容 "+near.length+" 颗"+
      (distances[0]?"，最近 "+distances[0].ref+" 焊盘中心距 "+mm(distances[0].d):"")+"，需核对回流");
  }
  const reg=components.find(c=>/AMS1117-3\.3/i.test(c.deviceName ?? ""));
  if (reg) {
    const powerNets=nets(reg.id);
    if (powerNets.includes("+5V") && powerNets.includes("+3V3")) {
      const current=amps("+3V3");
      hw("AMS1117-3.3","warn","P = (5 − 3.3) × "+current+" = "+(1.7*current).toFixed(2)+
        " W，温升约为 P × θJA，假设 60 °C/W 时 "+(102*current).toFixed(1)+" °C，热阻及最低压差待核");
    } else hw("AMS1117-3.3","unknown","未识别 5 V 至 3.3 V 供电路径");
  }
  const tvs=components.filter(c=>/ESD|TVS|SMF5\.0A/i.test(c.deviceName ?? ""));
  hw("ESD / TVS","warn",tvs.length?tvs.map(c=>c.designator+" "+c.deviceName+"（"+nets(c.id).join("/")+"）").join("、")+"，复核数据线保护":"未识别保护器件");
  const polar=components.filter(c=>/^(?:D|LED|EC|U)[\d_]/.test(c.designator ?? ""));
  if (polar.length) {
    const missing=polar.filter(c=>!board.silk.some(t=>t.parentId===c.id && /^(?:\+|-|K|A|1)$/.test(t.value ?? "")));
    hw("极性与 1 脚",missing.length?"warn":"pass",missing.length?"未识别独立文字标记 "+missing.map(c=>c.designator).join("、")+"，核对图形丝印":"有文字标记");
  }
  const devices=(spec.devices ?? []).filter((d,i)=>!i || components.some(c=>c.properties.key.supplierId===d.supplierId));
  const undefinedPins=devices.flatMap(d=>(d.symbol?.pins ?? []).filter(p=>!p.direction || p.direction==="Undefined")
    .map(p=>d.supplierId+"."+p.pinNumber+" "+p.pinName));
  hw("Undefined 方向",!devices.length || devices.some(d=>!d.symbol?.pins?.length)?"unknown":undefinedPins.length?"warn":"pass",
    devices.length ? undefinedPins.length+" 脚方向未知，按手册核对":"未提供符号几何");

  const cli=group("JLCEDA Pro 官方 CLI","器件库 · 格式校验 · 无头副本");
  const {format,official}=spec;
  if (devices.length || format || official) tools.push("JLCEDA Pro CLI");
  const geometry=devices.map(d=>{
    const part=components.find(c=>c.properties.key.supplierId===d.supplierId);
    const count=pads.filter(p=>p.componentId===part?.id).length;
    const matches=part && part.footprintName===d.footprintTitle && count===d.padCount && d.pinCount &&
      d.symbol?.pins?.length===d.pinCount && d.footprint?.pads?.length===d.padCount && !d.unmappedPinNumbers?.length;
    return {d,count,matches};
  });
  for (const {d,count,matches} of geometry.slice(0,1)) {
    cli(d.supplierId,matches?"pass":"warn",
      d.footprintTitle+"，库 "+d.pinCount+" 脚 / "+d.padCount+" 焊盘，PCB "+count+" 焊盘");
  }
  if (geometry.length>1) {
    const missed=geometry.slice(1).filter(g=>!g.matches);
    cli("配套器件",missed.length?"warn":"pass",(geometry.length-1)+" 种料号，"+(missed.length?"复核 "+missed.map(g=>g.d.supplierId).join("、"):"封装名及焊盘数匹配"));
  }
  if (!devices.length) cli("料号与几何","unknown","未提供本轮查库记录");
  const files=format?.files ?? [];
  const complete=[".epcb2",".esch2"].every(ext=>files.some(f=>f.file.endsWith(ext)));
  const notes=files.flatMap(f=>f.problems??[]);
  const infos=notes.filter(n=>n.severity==="info").length;
  cli("格式",!format?"unknown":!format.ok || notes.some(n=>n.severity==="error")?"fail":
    !complete || files.some(f=>!f.problems)?"unknown":notes.length>infos?"warn":"pass",
    format ? files.length+" 份文件，"+(notes.length-infos)+" 条问题、"+infos+" 条信息":spec.formatError || "未执行");
  const erc=official?.erc ?? [], issues=erc.flatMap(e=>e.problems ?? []);
  const warnings=issues.filter(p=>(p as {type?:string})?.type==="warn").length;
  cli("ERC",!erc.length || erc.some(e=>!e.problems || e.error)?"unknown":issues.length>warnings?"fail":warnings?"warn":"pass",
    spec.officialError || erc.find(e=>e.error)?.error || (erc.length?erc.length+" 页，"+issues.length+" 组问题（"+warnings+" 警告）":"未执行"));
  cli("网表同步",!official?"unknown":official.sync.ok?"pass":"fail",official?.sync.error || (official?.sync.ok?"返回 true":"未完成"));
  const drc=official?.drc;
  cli("DRC",!drc?.problems || drc.error?"unknown":drc.problems.length?"fail":"pass",drc?.error ?? (drc?.problems?drc.problems.length+" 类违规":"未完成"));
  const items=groups.flatMap(g=>g.items);
  const score=items.filter(i=>i.status==="pass").length;
  const grade=items.some(i=>i.status==="fail")?"发现风险":score<items.length?"待人工复核":"初筛通过";
  return {grade,score,total:items.length,groups,tools,undefinedPins};
}
