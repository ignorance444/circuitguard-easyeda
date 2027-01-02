import type {BoardSnapshot} from "../semantic/inspectBoard.ts";
import type {LibraryDevice} from "../cli/libraryLookup.ts";
import {semanticDiff, type Locks} from "../diff/semanticDiff.ts";
import type {WishSpec} from "../wish/wishParser.ts";
import type {BoardOverrides} from "./boardMods.ts";

export function resolveLocks(board:BoardSnapshot, previous:Locks|undefined, requested:WishSpec["locks"],text:string):Locks {
  const refs=new Set(board.components.map(c=>c.designator).filter((s):s is string=>!!s));
  const known=new Set(Object.keys(board.graph.nets));
  const list=(raw:unknown)=>{
    if(raw===undefined) return [];
    if(!Array.isArray(raw)||!raw.every(n=>typeof n==="string")) throw Error("锁记录无效，已暂停改版。");
    return raw as string[];
  };
  const designators=new Set(list(previous?.designators));
  const nets=new Set(list(previous?.nets));
  let holes=!!previous?.holes,outline=!!previous?.outline;
  // 必须显式解锁。不能借用疑问句、否定句或新指令清空已有约束。
  for (const m of text.normalize("NFKC").matchAll(/(?:^|[,。;])\s*(?:请)?(?:先)?(?:解锁|解除锁定)\s*(网络|走线)?\s*(板框|安装孔|[+\w.-]+)/gi)) {
    const name=m[2]!.toUpperCase();
    if(m[1]) nets.delete(name);
    else if(name==="安装孔") holes=false;
    else if(name==="板框") outline=false;
    else designators.delete(name);
  }
  for(const c of board.components) {
    if (c.designator && (c.locked || requested.connectors && /^(?:J|P|USB|CON)(?:\d|_)/i.test(c.designator)))
      designators.add(c.designator);
  }
  for(const ref of requested.designators) designators.add(ref);
  for(const n of requested.nets ?? []) nets.add(n);
  if(requested.power) for(const n of known) if(/^(?:GND|VCC|VDD|VBUS|\+?3V3|\+?5V)$/i.test(n)) nets.add(n);
  for(const name of designators) if(!refs.has(name)) throw Error("未找到锁定位号 "+name+"，请核对原工程。");
  for(const name of nets) if(!known.has(name)) throw Error("未找到锁定网络 "+name+"，请核对原工程。");
  return {designators:[...designators].sort(),nets:[...nets].sort(),holes:holes||requested.holes,outline:outline||!!requested.outline};
}

export function lockSummary(locks:Locks) {
  return [...(locks.designators??[]),...(locks.nets??[]).map(n=>"网络 "+n),
    ...(locks.holes?["安装孔"]:[]),...(locks.outline?["板框"]:[])].join("、");
}

import {managedPlanes} from "./groundPlane.ts";

export function checkRevision(board:BoardSnapshot, base:BoardOverrides, next:BoardOverrides, locks:Locks) {
  const allowed=new Set<string>();
  if(base.usbConnector!==next.usbConnector) for(const ref of ["USB1","R_CC1","R_CC2"]) allowed.add(ref);
  if(next.cooling && base.regulator==="AP63203" && board.components.some(c=>c.designator==="L1" && c.angle===90)) allowed.add("L1");
  if(base.regulator!==next.regulator)
    for(const ref of ["U_REG","C_IN1","C_IN2","C_OUT1","C_OUT2","C_BST","L1"]) allowed.add(ref);
  if(base.tvs!==next.tvs) allowed.add("D1");
  if(base.powerLed!==next.powerLed) for(const ref of ["LED_PWR","R_PWR"]) allowed.add(ref);
  for(let i=Math.min(base.userButtons??0,next.userButtons??0)+1;i<=Math.max(base.userButtons??0,next.userButtons??0);i++) {
    allowed.add("SW_USER"+i); allowed.add("R_USER"+i);
  }
  const chipChanged=base.chipId!==next.chipId;
  if(chipChanged) allowed.add("U1");
  const conflicts=locks.designators?.filter(id=>allowed.has(id)) ?? [];
  if(locks.outline && (base.boardMm?.width!==next.boardMm?.width || base.boardMm?.height!==next.boardMm?.height))
    conflicts.push("板框");
  if(conflicts.length) throw Error("锁定冲突："+conflicts.map(ref=>ref==="D1"?"D1（TVS）":ref).join("、")+
    " 不能修改或删除。请先明确解锁。");
  if((board.pours.length && !managedPlanes(board))||board.fills.length||board.slots.length||board.keepouts.length||board.constraints.length||
    board.lines.some(l=>l.netName)||board.holes.length)
    throw Error("现有板含模板不能保留的铜区、安装孔或特殊图元，暂停自动改版。");
  return (after:BoardSnapshot,library:LibraryDevice[])=>{
    // 旧工程可能只保存了 C 编号。相同料号用本轮官方库补全空值，绝不覆盖已有标称值。
    const devices=new Map(library.map(d=>[d.supplierId,d]));
    const baseline={...board,components:board.components.map(c=>{
      const key=c.properties.key;
      const value=key.supplierId && devices.get(key.supplierId)?.attributes?.Value;
      if (key.value || !value || typeof value!=="string") return c;
      return {...c,properties:{...c.properties,key:{...key,value}}};
    })};
    const diff=semanticDiff(baseline,after,locks);
    if(diff.blocked) throw Error("锁定冲突："+diff.lockViolations.join("、"));
    const unexpected=diff.components.filter(c=>!allowed.has(c.key) && !chipChanged);
    if(unexpected.length) throw Error("发现需求外的器件改动："+unexpected.map(c=>c.key).join("、"));
    if(!chipChanged && diff.holes.length) throw Error("安装孔发生意外变化。");
    if(!chipChanged) {
      const changedNets=new Set(diff.nets.map(n=>n.name));
      const unchangedEnds=(ends:typeof board.graph.nets[string]|undefined)=>(ends??[])
        .filter(e=>!allowed.has(e.designator??"")).map(e=>JSON.stringify([e.designator,e.padNumber])).sort();
      for(const net of diff.nets) {
        if(JSON.stringify(unchangedEnds(net.from))!==JSON.stringify(unchangedEnds(net.to)))
          throw Error("需求外的引脚接线发生变化："+net.name);
      }
      const planesChanged=managedPlanes(after) && (!board.pours.length || diff.outlineChanged);
      for(const net of diff.routing) if(!changedNets.has(net) && !(net==="GND" && planesChanged) &&
        ![...(board.graph.nets[net]??[]),...(after.graph.nets[net]??[])].some(e=>allowed.has(e.designator??"")))
        throw Error("需求外的走线发生变化："+net);
    }
    if(!after.estimatedBoardMm || !next.boardMm || Math.abs(after.estimatedBoardMm.width-next.boardMm.width)>.02 ||
      Math.abs(after.estimatedBoardMm.height-next.boardMm.height)>.02) throw Error("板框回读与目标不符。");
    const parts=new Map(after.components.map(c=>[c.designator,c.properties.key.supplierId]));
    if(parts.get("U1")!==next.chipId || parts.get("USB1")!==(next.usbConnector==="micro-usb"?"C2688802":"C165948") ||
       parts.get("U_REG")!==(next.regulator==="AP63203"?"C780769":"C2891839") ||
       parts.has("D1")!==next.tvs || parts.has("LED_PWR")!==next.powerLed || parts.has("R_PWR")!==next.powerLed ||
       [1,2].some(i=>parts.has("SW_USER"+i)!==(i<=(next.userButtons??0)) || parts.has("R_USER"+i)!==(i<=(next.userButtons??0))))
      throw Error("回读元件清单没有满足全部改版要求。");
    const changed=diff.components.map(c=>({ref:c.key,kind:c.kind,fields:c.fields,dx:c.dx,dy:c.dy}));
    const nets=diff.nets.map(n=>n.name);
    return {locks,changed,nets,routing:diff.routing,outlineChanged:diff.outlineChanged,
      unchanged:after.components.length-changed.filter(c=>c.kind!=="removed").length,
      from:board.estimatedBoardMm,to:after.estimatedBoardMm};
  };
}
