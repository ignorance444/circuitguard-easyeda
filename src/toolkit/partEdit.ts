import {readFile,lstat} from "node:fs/promises";
import {join,dirname} from "node:path";
import type {LibraryDevice,lookupDevicesViaCli} from "../cli/libraryLookup.ts";
import type {PartEdit,SensorWish} from "../wish/wishParser.ts";
import {planSensor,verifySensorPart,sensorDistance} from "./sensor.ts";
import {inspectProject,type BoardSnapshot} from "../semantic/inspectBoard.ts";
import {semanticDiff,type Locks} from "../diff/semanticDiff.ts";
import {managedPlanes} from "./groundPlane.ts";
import {readLab,verifyLab} from "./labBoards.ts";
import {libraryPart,schematicLinks} from "./mcuStarterBuilder.ts";
import {routeStandard} from "./standardRouting.ts";
import type {Connection} from "./standardPower.ts";

type Part=ReturnType<typeof libraryPart>;
type Point=[number,number];
type Design={name:string;board:{width:number;height:number;layers:number};parts:Part[];
  pcb:{place:Record<string,Connection["place"]>;refPositions:Record<string,Point>;silk:{text:string;x:number;y:number}[]};
  blocks?:{title:string;parts:string[];desc?:string}[];
  sch:{place:Record<string,Connection["place"]>;frames?:Record<number,number[]>}};
type State={locks?:Locks;managed?:boolean};
const clean=(s:string)=>s.replace(/[^\w.\u4e00-\u9fff-]/g,"_").slice(0,80);
const unassigned="NC";
const netList=(p:Part)=>Object.values(p.pins).filter(n=>n!==unassigned);
function requirePins(p:Part,b:BoardSnapshot,at:Connection["place"]) {
  const c=b.components.find(c=>c.designator===p.id);
  if(!c || c.properties.key.supplierId!==p.supplierId || !at || c.x!==at[0] || c.y!==at[1] ||
    ((c.angle??0)-at[2])%360!==0 || c.layerId!==1)throw Error(p.id+" 的原件、位置或朝向与设计记录不一致。");
  const pads=b.pads.filter(t=>t.componentId===c.id);
  if(pads.length!==p.footprint.pads.length || pads.some(pad=>p.pins[pad.padNumber]!==(pad.net || unassigned)) ||
    Object.keys(p.pins).some(n=>!pads.some(t=>t.padNumber===n)))throw Error(p.id+" 引脚与实际 PCB 不符。");
}

async function metadata<T>(dir:string,name:string,optional=false):Promise<T|undefined>{
  const path=join(dirname(dir),name);
  const file=await lstat(path).catch((e:NodeJS.ErrnoException)=>{if(e.code!=="ENOENT")throw e;});
  if(!file && optional)return;
  if(!file?.isFile() || file.size>12*1024*1024)throw Error("需要本软件生成的完整工程和 "+name+"，请保留 project 同级的设计与器件库文件。");
  return JSON.parse(await readFile(path,"utf8"));
}

export async function planParts(dir:string,edits:PartEdit[],wish?:SensorWish){
  const b=await inspectProject(dir);
  const sensor=wish?planSensor(b,wish):undefined;
  if(sensor)edits=sensor.edits;
  const custom=await metadata<State>(dir,"custom-spec.json",true);
  const lab=custom?undefined:await readLab(dir);
  const state=custom??await metadata<State>(dir,"board-spec.json",true);
  if(!lab && !state)throw Error("请打开保留设计记录的实验板或标准板，自定义导入工程仅可查看对比。");
  if(b.readOnly || b.pcbCount!==1 || b.stackup.filter(l=>l.kind==="copper").length!==2 ||
    b.pours.length && !managedPlanes(b) || b.fills.length || b.keepouts.length || b.holes.length ||
    b.constraints.length || b.slots.length || b.lines.some(l=>l.netName) || b.traces.some(t=>t.arc))
    throw Error("自由改版需可编辑的双层矩形单板，不能覆盖自定义铜区、孔槽、弧线或禁布规则。");
  if(lab)verifyLab(lab,b);
  const design=(await metadata<Design>(dir,"design.json"))!;
  const {board,parts,pcb}=design;
  const outline=b.outlines[0];
  if(board.layers!==2 || b.outlines.length!==1 || !Array.isArray(outline) || outline[0]!=="R" ||
    outline[1]!==0 || outline[2]!==board.height || outline[3]!==board.width || outline[4]!==board.height ||
    outline[5] || outline[6] || parts.length!==b.components.length || parts.length>200 ||
    new Set(parts.map(p=>p.id)).size!==parts.length)throw Error("板框或器件清单与原工程记录不一致。");
  for(const p of parts)requirePins(p,b,pcb.place[p.id]!);
  const locked=new Set([...(state?.locks?.designators??[]),...b.components.filter(c=>c.locked).map(c=>c.designator!),
    ...(lab?parts.filter(p=>/^J\d/.test(p.id)).map(p=>p.id):[])]);
  const locks:Locks={...state?.locks,designators:[...locked],outline:true,
    nets:state?.locks?.nets??(lab?.kind==="multi"?["SPI_CS","SPI_MISO","SPI_MOSI","SPI_SCK","UART_RX","UART_TX"]:[])};
  const remove=new Set<string>(),affected=new Set<string>(),rows:string[]=[];
  const count=new Map<string,number>();
  function countNet(n:string,delta:number){if(n!==unassigned)count.set(n,(count.get(n)??0)+delta);}
  for(const p of parts)for(const n of netList(p))countNet(n,1);
  for(const e of edits){
    const found=parts.find(p=>p.id===e.ref);
    if(e.op==="remove"){
      if(!found)throw Error("当前板未找到 "+e.ref+"。");
      if(locked.has(e.ref))throw Error(e.ref+" 已锁定，不能删除。");
      remove.add(e.ref);
      for(const n of netList(found)){affected.add(n);countNet(n,-1);}
      rows.push("| 删除 | "+e.ref+" | "+found.supplierId+" | "+netList(found).join(" · ")+" |");
    }else{
      if(found)throw Error(e.ref+" 已存在，请换一个位号。");
      for(const n of Object.values(e.pins))if(n!==unassigned){affected.add(n);countNet(n,1);}
      rows.push("| 新增 | "+e.ref+" | "+e.code+" | "+Object.entries(e.pins).map(([k,n])=>k+" → "+n).join(" · ")+" |");
    }
  }
  for(const n of affected){
    if(locks.nets?.includes(n))throw Error("锁定网络 "+n+" 不能改线。");
    if(count.get(n)===1)throw Error("改版后 "+n+" 只有一个端点，请检查网络名或同时处理配套器件。");
    if((n==="GND" || n==="+3V3") && !count.get(n))throw Error("不能移除整个 "+n+" 供电网络。");
  }
  const kept=parts.filter(p=>!remove.has(p.id));
  if(!kept.length || kept.length+edits.length-remove.size>200)throw Error("请保留原板器件，单板最多支持 200 个器件。");
  const summary="| 操作 | 位号 | 立创料号 | 引脚网络 |\n|---|---|---|---|\n"+rows.join("\n")+
    "\n\n自动选位，重布 "+[...affected].join("、")+"。原板框和保留器件的位置不变。";
  return {b,dir,design,edits,kept,remove,locks,summary,sensor,affected};
}
type Plan=Awaited<ReturnType<typeof planParts>>;

type Box=[number,number,number,number];
function box(p:Part,[x,y,angle]:Connection["place"]):Box{
  const [l,t,r,b]=p.footprint.outline as Box;
  const a=angle*Math.PI/180;
  const corners=[l,r].flatMap(u=>[t,b].map(v=>[x+u*Math.cos(a)-v*Math.sin(a),y+u*Math.sin(a)+v*Math.cos(a)] as Point));
  const xs=corners.map(p=>p[0]),ys=corners.map(p=>p[1]);
  return [Math.min(...xs),Math.min(...ys),Math.max(...xs),Math.max(...ys)];
}

// 既有器件、孔和保留线路为固定障碍。按同网近邻距离及可用面积确定一组分散的备选位置。
function locate(p:Part,plan:Plan,used:Box[],attempt:number,anchor?:Point):Connection["place"]{
  const {design:{board},b,affected}=plan;
  const [l,t,r,d]=box(p,[0,0,0]);
  const nets=new Set(netList(p)),targets=b.pads.filter(v=>v.net && nets.has(v.net) && "x" in v);
  const candidates:Array<{at:Connection["place"];score:number}>=[];
  const fixed=b.traces.filter(t=>!affected.has(t.netName));
  const step=Math.max(40,Math.ceil(Math.sqrt(board.width*board.height/7000)));
  for(let x=Math.ceil((55-l)/step)*step;x+r<=board.width-55;x+=step)
    for(let y=Math.ceil((55-t)/step)*step;y+d<=board.height-95;y+=step){
      const left=x+l-32,right=x+r+32,low=y+t-32,high=y+d+68;
      if(used.some(([a,b,c,d])=>left<c && a<right && low<d && b<high))continue;
      if(b.vias.some(v=>!affected.has(v.net) && v.x!>left && v.x!<right && v.y!>low && v.y!<high))continue;
      if(fixed.some(line=>{
        if(Math.max(line.startX!,line.endX!)<left || Math.min(line.startX!,line.endX!)>right ||
           Math.max(line.startY!,line.endY!)<low || Math.min(line.startY!,line.endY!)>high)return false;
        const dx=line.endX!-line.startX!,dy=line.endY!-line.startY!;
        const values=[left,right].flatMap(a=>[low,high].map(v=>dx*(v-line.startY!)-dy*(a-line.startX!)));
        return Math.min(...values)<=0 && Math.max(...values)>=0;
      }))continue;
      const closest=new Map<string,number>();
      for(const pad of targets)if("x" in pad && pad.net)closest.set(pad.net,Math.min(closest.get(pad.net)??Infinity,Math.hypot(pad.x-x,pad.y-y)));
      let score=[...closest.values()].reduce((a,b)=>a+b,0)+.08*Math.hypot(x-board.width/2,y-board.height/2);
      if(anchor){
        // 去耦电容 1 脚朝左，靠近传感器右侧的 VDD，不随重试次数远离电源脚。
        const [ ,dx,dy]=p.footprint.pads.find(pad=>pad[0]==="1")!;
        if(x+dx<=anchor[0])continue;
        score=Math.hypot(x+dx-anchor[0],y+dy-anchor[1]);
        if(score*.0254>4)continue;
      }else if(p.id===plan.sensor?.ref){
        // 优先在板边通风处成对摆放，给板上稳压器等热源留出距离。
        const edge=Math.min(x+l,board.width-x-r,y+t,board.height-y-d);
        const regulator=plan.design.pcb.place.U_REG;
        const distance=regulator?Math.hypot(x-regulator[0],y-regulator[1]):Infinity;
        score+=edge*4+Math.max(0,800-distance)*6+(x+360>board.width?5000:0);
      }
      candidates.push({at:[x,y,0],score});
    }
  candidates.sort((a,b)=>a.score-b.score);
  const options:Connection["place"][]=[];
  for(const c of candidates){
    if(options.every(([x,y])=>Math.hypot(x-c.at[0],y-c.at[1])>=160))options.push(c.at);
    if(options.length>attempt)break;
  }
  if(!options.length)throw Error(p.id+" 找不到能避开原器件及保留走线的安装位置。");
  return options[attempt%options.length]!;
}

export async function prepareParts(plan:Plan,lookup:typeof lookupDevicesViaCli,signal:AbortSignal,progress:(s:string)=>void){
  const {dir,b,design,kept,remove,edits}=plan;
  const library=[(await metadata<LibraryDevice>(dir,"library.json"))!,...(await metadata<LibraryDevice[]>(dir,"companions.json"))!];
  const devices=new Map(library.map(d=>[d.supplierId,d]));
  const parts:Part[]=kept.map(({id,name,value,symbol,footprint,verifiedSource,supplierId,pinoutSource,pins})=>{
    const device=devices.get(supplierId);
    if(!device)throw Error(id+" 缺少原始库记录。");
    const original=libraryPart(device,(_,n)=>pins[n]!);
    if(JSON.stringify(original.footprint.pads)!==JSON.stringify(footprint.pads))throw Error(id+" 焊盘已偏离原始库记录。");
    return {id,name,value,symbol,footprint:{...original.footprint,designator:footprint.designator},verifiedSource,supplierId,pinoutSource,pins};
  });
  const add=edits.filter((e):e is Extract<PartEdit,{op:"add"}>=>e.op==="add");
  const codes=[...new Set(add.map(e=>e.code))];
  for(let i=0;i<codes.length;i+=3){
    const batch=codes.slice(i,i+3);
    progress("嘉立创器件库 · 核验 "+batch.join("、")+" 的符号与焊盘");
    const result=await lookup(batch,{limit:1,signal});
    signal.throwIfAborted();
    for(const code of batch){
      const matches=result.items.filter(d=>d.supplierId===code);
      if(result.status!=="ok" || matches.length!==1)throw Error(code+" 未取得唯一可核验的官方器件。"+(result.reason??""));
      const d=matches[0]!;
      if(plan.sensor)verifySensorPart(plan.sensor,d);
      const old=devices.get(code);
      if(old && kept.some(p=>p.supplierId===code) && (old.footprintUuid!==d.footprintUuid || old.symbolUuid!==d.symbolUuid))
        throw Error(code+" 库版本发生变化，请先复核现有实例。");
      devices.set(code,d);
    }
  }
  for(const e of add){
    const device=devices.get(e.code)!;
    const p=libraryPart(device,(_,num)=>{
      if(!Object.hasOwn(e.pins,num))throw Error(e.ref+" 漏接 "+num+" 脚，需明确每个引脚的网络。");
      return e.pins[num]!;
    });
    if(Object.keys(e.pins).length!==Object.keys(p.pins).length || !netList(p).length)throw Error(e.ref+" 指定的引脚与官方符号不匹配。");
    p.id=e.ref;p.name=clean(p.name);p.value=clean(device.attributes?.Value || p.value);
    p.symbol.name=clean(p.symbol.name);
    p.footprint.designator=p.symbol.designator=e.ref.replace(/\d+$/,"");
    parts.push(p);
  }
  const place={...design.pcb.place},sch={...design.sch.place},refPositions={...design.pcb.refPositions};
  for(const id of remove){delete place[id];delete sch[id];delete refPositions[id];}
  const added=parts.slice(kept.length);
  let floor=Math.min(...kept.map(p=>sch[p.id]![1]+Math.min(...p.symbol.pins.map(pin=>pin.y))))-160;
  const span=added.reduce((height,p)=>{
    const ys=p.symbol.pins.map(pin=>pin.y);
    return height+Math.max(...ys)-Math.min(...ys)+130;
  },0);
  let column=210;
  if(added.length && (floor<span || design.blocks?.length)){
    // 图纸按右上界扩展，不在下边界以外放符号或电源标记。
    const right=Math.max(...Object.values(design.sch.frames??{}).map(r=>r[2]!),
      ...kept.flatMap(p=>p.symbol.pins.map(pin=>sch[p.id]![0]+pin.x+80)));
    column=Math.ceil((right+175-Math.min(...added.flatMap(p=>p.symbol.pins.map(pin=>pin.x))))/10)*10;
    floor=Math.max(700,span);
  }
  for(const p of added){
    const ys=p.symbol.pins.map(pin=>pin.y);
    sch[p.id]=[column,floor-Math.max(...ys),0];
    floor-=Math.max(...ys)-Math.min(...ys)+130;
  }
  // 原有图形已调整过符号边界，重算短线与标签时仅在副本上调整，避免连续改版撑大符号。
  const links=schematicLinks(structuredClone(parts),sch);
  let routed:ReturnType<typeof routeStandard>|undefined;
  const fixed=kept.map(p=>box(p,place[p.id]!));
  if(plan.sensor){
    // 配对选位时给现有接口丝印和位号留出字形空间，避免压到针脚说明。
    const labels=[...design.pcb.silk,...kept.map(p=>{
      const [x,y]=refPositions[p.id]??place[p.id]!;
      return {text:p.id,x,y};
    })];
    for(const {x,y,text} of labels){
      const half=Math.max(24,text.length*12);
      fixed.push([x-half,y-20,x+half,y+20]);
    }
  }
  const attempts=plan.sensor?8:added.length?4:1;
  for(let attempt=0;attempt<attempts;attempt++){
    signal.throwIfAborted();
    const used=fixed.slice();
    progress("自动选位与双层布线 · "+[...plan.affected].join("、")+(attempt?" · 第 "+(attempt+1)+" 次":""));
    try{
      for(const p of added){
        let anchor:Point|undefined;
        if(plan.sensor?.cap===p.id){
          const chip=added.find(q=>q.id===plan.sensor!.ref)!;
          const [,dx,dy]=chip.footprint.pads.find(pad=>chip.pins[pad[0]]==="+3V3")!;
          const [x,y]=place[chip.id]!;
          anchor=[x+dx,y+dy];
        }
        const at=locate(p,plan,used,anchor?0:attempt,anchor);
        place[p.id]=at;
        const occupied=box(p,at);
        used.push(occupied);refPositions[p.id]=[at[0],occupied[3]+40];
      }
      routed=routeStandard(parts.map(p=>({id:p.id,pins:p.pins,value:p.value,place:place[p.id]!,device:devices.get(p.supplierId)!})),design.board,b,!!plan.sensor && attempt%2===1);
      break;
    }catch(e){if(attempt===attempts-1)throw e;}
  }
  if(!routed)throw Error("没有找到可用的布线结果。");
  const device=devices.get((parts.find(p=>p.id==="U1")??parts[0]!).supplierId)!;
  const companions=[...new Set(parts.map(p=>devices.get(p.supplierId)!))];
  const expected=parts.map(p=>({id:p.id,pins:p.pins,padCount:p.footprint.pads.length}));
  // 标准板按模块分框。删除空模块时同时重排框号，给新增器件单独留出一块图面。
  const blocks:NonNullable<Design["blocks"]>=[],frames:Record<number,number[]>={};
  if(design.blocks?.length){
    for(const [index,section] of design.blocks.entries()){
      const refs=section.parts.filter(id=>!remove.has(id));
      if(!refs.length)continue;
      blocks.push({...section,parts:refs});
      const frame=design.sch.frames?.[index+1];
      if(frame)frames[blocks.length]=frame;
    }
    if(added.length){
      const xs=added.flatMap(p=>p.symbol.pins.map(pin=>sch[p.id]![0]+pin.x));
      const ys=added.flatMap(p=>p.symbol.pins.map(pin=>sch[p.id]![1]+pin.y));
      blocks.push({title:"新增器件",parts:added.map(p=>p.id)});
      frames[blocks.length]=[Math.min(...xs)-115,Math.min(...ys)-60,Math.max(...xs)+155,Math.max(...ys)+75];
    }
  }
  const silk=design.pcb.silk.filter(s=>!partsOfRemovedLabels(s,design,remove));
  const raw=JSON.stringify({name:design.name,board:design.board,parts,blocks:blocks.length?blocks:undefined,
    sch:{...design.sch,frames:blocks.length?frames:undefined,place:sch,...links},
    pcb:{place,refPositions,silk,...routed}});
  // 旧版库可能没有 Value 属性。同料号新增器件查到更完整的属性时不能顺带改写原件。
  const preserveBlankValues=new Set(b.components.filter(c=>!c.properties.key.value && !remove.has(c.designator!))
    .map(c=>c.designator!));
  return {device,companions,raw,expected,note:"器件自由改版",parts,place,preserveBlankValues};
}

function partsOfRemovedLabels(s:{text:string;x:number;y:number},design:Design,remove:Set<string>){
  for(const id of remove){
    const [x,y]=design.pcb.place[id]!;
    if(id.startsWith("LED") && s.text==="+" && s.x===x-140 && s.y===y)return true;
    if(id.startsWith("SW_") && s.text===id.slice(3) && s.x===x && s.y===y-175)return true;
    if(id.startsWith("J_") && Math.abs(s.x-x)<100 && Math.abs(s.y-y)<600 &&
        Object.values(design.parts.find(p=>p.id===id)!.pins).includes(s.text))return true;
    if(id==="USB1" && ["TYPE-C","MICRO-USB"].includes(s.text))return true;
    if(id==="U_REG" && ["AMS1117-3.3","AP63203 3V3"].includes(s.text))return true;
    if(id==="U1" && s.text==="ESP32-S3")return true;
  }
  return false;
}

export function checkParts(plan:Plan,starter:Awaited<ReturnType<typeof prepareParts>>,after:BoardSnapshot){
  for(const p of starter.parts)requirePins(p,after,starter.place[p.id]!);
  if(plan.sensor)sensorDistance(after,plan.sensor);
  const diff=semanticDiff(plan.b,after,plan.locks);
  if(diff.blocked || diff.holes.length || diff.outlineChanged || diff.components.length!==plan.edits.length ||
     diff.components.some(c=>!plan.edits.some(e=>e.ref===c.key && (e.op==="add"?"added":"removed")===c.kind)) ||
     after.components.length!==starter.parts.length || diff.nets.some(n=>!plan.affected.has(n.name)) ||
     diff.routing.some(n=>!plan.affected.has(n) && !(n==="GND" && !plan.b.pours.length && managedPlanes(after))) ||
     managedPlanes(plan.b) && !managedPlanes(after))
    throw Error("实际版图与计划不符，已阻止发布。请检查锁定项、器件和非目标走线。"+diff.lockViolations.join("、"));
  return diff;
}
