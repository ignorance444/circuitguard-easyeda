import { readFile,lstat } from "node:fs/promises";
import { join,dirname } from "node:path";
import type { LibraryDevice } from "../cli/libraryLookup.ts";
import type { BoardSnapshot } from "../semantic/inspectBoard.ts";
import { semanticDiff } from "../diff/semanticDiff.ts";
import type { Connection } from "./standardPower.ts";
import { libraryPart,schematicLinks } from "./mcuStarterBuilder.ts";
import { routeStandard } from "./standardRouting.ts";
import {managedPlanes} from "./groundPlane.ts";

export const titles={gpio:"GPIO 手焊实验板",i2c:"I²C EEPROM 教学扩展板",multi:"多接口原型验证底板"};
export type Lab=keyof typeof titles;
import type {LabEdit} from "../wish/wishParser.ts";
export type LabSpec={kind:Lab;extended:boolean;pin?:number;color?:"red"|"green";address?:number;
  pull?:3300|4700;memory?:boolean;button?:boolean};

export function reviseLab(current:LabSpec,edit:LabEdit) {
  if(edit.error)throw Error(edit.error);
  const next={...current};
  if(edit.ground && Object.keys(edit).length===1)return next;
  const fail=(message:string):never=>{throw Error(message+" 原工程未变。");};
  if(current.kind==="gpio") {
    if(!edit.color || edit.pull || edit.memory || edit.button || edit.address!==undefined)
      return fail("GPIO 板当前支持在 J1.5–8 加一颗红灯或绿灯及限流电阻。");
    if(current.extended)return fail("LED2 已安装，请勿重复追加。");
    if(edit.pin!==undefined && (edit.pin<5 || edit.pin>8)) return fail("引脚冲突。J1.1–4 已分配，请用 J1.5–8。");
    return {...next,color:edit.color,pin:edit.pin??5,extended:true};
  }
  if(edit.color || edit.pin!==undefined || (edit.button && current.kind!=="multi")) return fail("这块板没有可用的对应引脚。");
  if(edit.pull)next.pull=edit.pull;
  if(current.kind==="i2c") {
    if(edit.memory && current.extended)return fail("U2 已安装，公共总线只预留两个芯片位置。");
    if(edit.memory)next.extended=true;
    if(edit.address===0x50)return fail("地址冲突。U1 已占用七位地址 0x50。");
  } else {
    next.memory=current.memory??current.extended;
    next.button=current.button??current.extended;
    if(edit.memory && next.memory || edit.button && next.button)return fail("追加器件已存在，请勿重复安装。");
    next.memory ||= !!edit.memory;
    next.button ||= !!edit.button;
    next.extended=next.memory || next.button;
  }
  if(edit.address!==undefined) {
    if(!(current.kind==="multi"?next.memory:next.extended)) return fail("未找到 U2，请同时说明新增 EEPROM。");
    if(edit.address<0x50 || edit.address>0x57) return fail("地址超出范围。");
    next.address=edit.address;
  }
  return next;
}
const fixed={gpio:["GPIO1","GPIO2","LED1_A"],i2c:[],
  multi:["UART_TX","UART_RX","SPI_CS","SPI_SCK","SPI_MOSI","SPI_MISO","GPIO1","LED1_A"]};
const v="+3V3",g="GND",nc="NC";
export async function readLab(dir:string):Promise<LabSpec|undefined> {
  const file=join(dirname(dir),"lab-spec.json");
  const stat=await lstat(file).catch(()=>undefined);
  if(!stat?.isFile() || stat.size>1024) return;
  const spec=JSON.parse(await readFile(file,"utf8"));
  if(!spec || !Object.hasOwn(titles,spec.kind) || typeof spec.extended!=="boolean") throw Error("实验板版本记录无效。");
  const {kind,extended,pin,color,address,pull,memory,button}=spec;
  if((pin!==undefined && (!Number.isInteger(pin)||pin<5||pin>8)) ||
     (color!==undefined && !["green","red"].includes(color)) ||
     (pull!==undefined && ![3300,4700].includes(pull)) ||
     (address!==undefined && (!Number.isInteger(address)||address<(kind==="i2c"?81:80)||address>87)) ||
     [memory,button].some(v=>v!==undefined && typeof v!=="boolean"))
    throw Error("无效的实验板参数，未改动工程。");
  return {kind,extended,pin,color,address,pull,memory,button};
}

export function labConflict(kind:Lab,text:string) {
  if(/[?？吗]|能否|如何|怎么|假如|如果|是否/.test(text)) return;
  if(kind==="gpio" && !/不要移动|不移动/.test(text) && /主排母|J1/i.test(text) && /移|挪|另一侧/.test(text))
    return "J1 的位置和朝向已锁定，无法移动主排母。原工程未变。";
  if(kind==="i2c" && /第二颗|U2|再加|新增/i.test(text) && /同(?:样|一|个)?(?:的)?地址|相同的?地址|地址相同|0x50/i.test(text))
    return "地址冲突。U1 已占用七位地址 0x50，U2 不能使用相同地址。可将 U2 的 A0 接到 3.3 V，改用 0x51。原工程未变。";
  if(kind==="multi" && /空闲|剩余/.test(text) && /禁止放置|禁布|禁放|禁止布置/.test(text) && /加|增|扩展/.test(text))
    return "放置空间不足。现有接口和 SPI 电路已锁定，空闲区域全部禁放后没有可用位置。未写入禁放区或新增器件。";
}
export function labPlan({kind,extended,pin=5,color="green",pull:resistance=4700,address=kind==="multi"?0x50:0x51,
  button:hasButton=extended,memory:hasMemory=extended}:LabSpec) {
  const parts:Array<{id:string;code:string;value:string;x:number;y:number;nets:string[]}>=[];
  const multi=kind==="multi", board=multi?{width:3937,height:2755,layers:2}:{width:2362,height:1574,layers:2};
  function part(id:string,code:string,value:string,x:number,y:number,...nets:string[]) {
    parts.push({id,code,value,x,y,nets});
  }
  function bypass(num:number,x:number,y:number) { part("C"+num,"C400087","100nF",x,y,v,g); }
  function pull(ref:string,net:string,x:number,y:number) {
    const low=resistance===3300 && (net==="SDA"||net==="SCL");
    part(ref,low?"C119427":"C119429",low?"3.3k":"4.7k",x,y,v,net);
  }
  function led(num:number,res:string,net:string,x:number,y:number) {
    const a="LED"+num+"_A";
    part(res,"C714068","1k",x,y,v,a);
    const red=num===1 || color==="red";
    part("LED"+num,red?"C598462":"C598459",red?"RED":"GREEN",x+500,y,a,net);
  }
  function button(ref:string,x:number,y:number) {
    pull(ref,"GPIO2",x,y+325);
    part("SW1","C93157","B3F-1000",x,y,g,g,"GPIO2","GPIO2");
  }
  function eeprom(num:number,x:number,y:number,addr:number) {
    part("U"+num,"C411624","24LC256",x,y,addr&1?v:g,addr&2?v:g,addr&4?v:g,g,"SDA","SCL",g,v);
    bypass(num,x-50,y+300);
  }
  let note="3.3 V 外接控制器，双层直插。";
  if(kind==="gpio") {
    const signal="GPIO"+(pin-2);
    part("J1","C718237","GPIO",1150,1430,v,g,"GPIO1","GPIO2",...[5,6,7,8].map(n=>extended && pin===n?signal:nc));
    led(1,"R1","GPIO1",520,890);
    button("R2",1770,585);
    bypass(1,525,1300);
    if(extended) led(2,"R3",signal,520,395);
    note+="J1.3 低电平点亮红灯，J1.4 按下接地，4.7 kΩ 上拉。"+(extended?"J1."+pin+" 低电平点亮"+(color==="green"?"绿":"红")+"灯，串联 1 kΩ。":"J1.5–8 预留。");
  } else if(kind==="i2c") {
    eeprom(1,600,500,0x50);
    part("J1","C718241","I2C",1180,1430,v,g,"SDA","SCL");
    pull("R1","SDA",620,1110);
    pull("R2","SCL",1740,1110);
    if(extended) eeprom(2,1750,500,address);
    note+="U1 地址 0x50。"+(extended?"U2 地址 0x"+address.toString(16)+"，A2–A0 为 "+(address&7).toString(2).padStart(3,"0")+"，另配 100 nF。":"")+"WP 接地，允许写入。";
  } else {
    part("U1","C511271","25LC256",1160,1450,"SPI_CS","SPI_MISO",v,g,"SPI_MOSI","SPI_SCK",v,v);
    bypass(1,1110,1750);
    part("J1","C2883729","HOST",1580,2600,v,g,"SDA","SCL","UART_TX","UART_RX","SPI_CS","SPI_SCK","SPI_MOSI","SPI_MISO","GPIO1",hasButton?"GPIO2":nc);
    part("J2","C718241","I2C",3440,2600,v,g,"SDA","SCL");
    part("J3","C5116483","UART",430,2600,v,g,"UART_TX","UART_RX");
    pull("R_CS","SPI_CS",595,1180);
    pull("R1","SDA",2580,2180);
    pull("R2","SCL",3380,2180);
    led(1,"R3","GPIO1",1020,520);
    if(hasMemory)eeprom(2,2950,1500,address);
    if(hasButton)button("R4",2950,480);
    note+="J2 接 I²C，J3 接 UART（以主控为准，TX 接对端 RX）。U1 为 SPI 存储器，片选上拉。"+
      (hasMemory?"U2 地址 0x"+address.toString(16)+"。":"")+(hasButton?"J1.12 接低有效按键。":"J1.12 预留。");
  }
  if(kind!=="gpio") note+="SDA、SCL 各一只 "+resistance/1000+" kΩ 上拉，按每线 100 pF 估算上升时间 "+Math.round(resistance*.08473)+" ns。外接模块自带上拉时需重算。";
  return {parts,board,note,ids:[...new Set(parts.map(p=>p.code))]};
}

export function labStarter(spec:LabSpec,devices:LibraryDevice[],previous?:BoardSnapshot) {
  const {parts:plan,board,note,ids}=labPlan(spec);
  const connections:Connection[]=plan.map(({id,code,nets,x,y,value})=>{
    const device=devices.find(d=>d.supplierId===code);
    if(!device || device.pinCount!==nets.length || device.padCount!==nets.length ||
       !device.footprint.pads?.every(p=>p.holeDiameter && nets[Number(p.padNumber)-1])) throw Error(id+" 的直插库信息未核实 "+code);
    const names:Record<string,string[]>={C411624:["A0","A1","A2","VSS","SDA","SCL","WP","VCC"],
      C511271:["CS#","SO","WP#","VSS","SI","SCK","HOLD#","VCC"],C598459:["A","K"],C598462:["A","C"]};
    if((code==="C119427" || code==="C119429") && device.attributes?.Value!==value+"Ω") throw Error(id+" 标称阻值未核实。");
    const check=names[code];
    if(check && !device.symbol.pins?.every(p=>check[Number(p.pinNumber)-1]===p.pinName)) throw Error(id+" 引脚定义变化。");
    return {id,device,value,place:[x,y,0],pins:Object.fromEntries(nets.map((n,i)=>[String(i+1),n]))};
  });
  const safe=(s:string)=>s.replace(/[^\w.\u4e00-\u9fff-]/g,"_");
  const place:Record<string,[number,number,number]>={},sch:typeof place={};
  const refPositions:Record<string,[number,number]>={},silk=[{text:"CG - "+spec.kind.toUpperCase()+"  3V3",x:415,y:96,origin:4}];
  const parts=connections.map(({id,device,value,place:at,pins},i)=>{
    const p=libraryPart(device,(_,n)=>pins[n]!);
    p.symbol.name=safe(p.symbol.name);
    p.symbol.designator=p.footprint.designator=id.replace(/[_\d].*$/,"");
    place[id]=at;
    sch[id]=[165+i%4*240,700-Math.floor(i/4)*180,0];
    const [x,y]=at;
    refPositions[id]=[x,y+(id.startsWith("U")?0:id==="SW1"?-180:90)];
    if(id.startsWith("J")) for(const pad of device.footprint.pads!) {
      const label=pins[pad.padNumber]!.replace("+3V3","3V3").replace("GPIO","G").replace("SPI_","").replace("UART_","");
      silk.push({text:label,x:x+pad.x,y:y-98,origin:4});
    }
    if(id.startsWith("LED")) silk.push({text:"+",x:x-140,y,origin:4});
    return {...p,id,value,name:safe(p.name)};
  });
  const expected=parts.map(p=>({id:p.id,pins:p.pins,padCount:p.footprint.pads.length}));
  const device=connections[0]!.device;
  const companions=devices.filter(d=>ids.includes(d.supplierId) && connections.some(c=>c.id!=="U1" && c.device===d));
  return {device,companions,note,expected,raw:JSON.stringify({name:"LAB_"+spec.kind.toUpperCase(),board,parts,
    sch:{place:sch,labelAtEnd:true,...schematicLinks(parts,sch)},pcb:{place,silk,refPositions,...routeStandard(connections,board,previous)}})};
}

export function previewLabChanges(prior:LabSpec,target:LabSpec,addPlanes=false) {
  const previous=labPlan(prior).parts;
  const describe=(p:typeof previous[number])=>{
    if(p.id==="U2") {
      const bits=p.nets.slice(0,3).reverse().map(n=>n===v?"1":"0").join("");
      return p.value+" · 0x"+(0x50+parseInt(bits,2)).toString(16);
    }
    if(p.id==="J1" || p.id==="LED2")return p.value+" · "+p.nets.join(" / ");
    return p.value;
  };
  const rows=addPlanes?["| GND | 无覆铜 | 顶层、底层铺地铜 |"]:[];
  for(const part of labPlan(target).parts) {
    const old=previous.find(p=>p.id===part.id);
    if(old && old.code===part.code && old.nets.join(" ")===part.nets.join(" "))continue;
    if(old && part.id==="J1") {
      part.nets.forEach((net,i)=>{
        if(net!==old.nets[i])rows.push("| J1."+(i+1)+" | "+old.nets[i]+" | "+net+" |");
      });
    } else rows.push("| "+part.id+" | "+(old?describe(old):"无")+" | "+describe(part)+" |");
  }
  return rows.length?"| 位号 | 当前 | 计划 |\n|---|---|---|\n"+rows.join("\n"):"";
}

export function verifyLab(spec:LabSpec,b:BoardSnapshot,before?:BoardSnapshot,prior:LabSpec={kind:spec.kind,extended:false}) {
  const {parts}=labPlan(spec);
  if((b.pours.length && !managedPlanes(b)) || b.fills.length || b.keepouts.length || b.slots.length || b.holes.length || b.constraints.length)
    throw Error("存在自定义铜区、孔槽或禁布区，暂停模板改版。");
  if(b.components.length!==parts.length || b.pads.length!==parts.reduce((s,p)=>s+p.nets.length,0)) throw Error("实验板器件或焊盘数量不符。");
  for(const p of parts) {
    const c=b.components.find(t=>t.designator===p.id);
    if(!c || c.properties.key.supplierId!==p.code || c.x!==p.x || c.y!==p.y || c.angle || c.layerId!==1)
      throw Error(p.id+" 料号、位置或方向不符。");
    const pads=b.pads.filter(a=>a.componentId===c.id);
    p.nets.forEach((net,i)=>{
      const pad=pads.find(a=>a.padNumber===String(i+1));
      if(!pad || (pad.net||nc)!==net) throw Error(p.id+"."+(i+1)+" 接线不符，应接 "+net);
    });
  }
  if(!before) return;
  verifyLab(prior,before);
  const replace=(prior.pull??4700)!==(spec.pull??4700) && spec.kind!=="gpio";
  const permitted=(ref:string)=>replace && /^R[12]$/.test(ref);
  const changes=semanticDiff(before,b,{designators:before.components.map(c=>c.designator!).filter(ref=>!permitted(ref)),outline:true,nets:fixed[spec.kind]});
  if(changes.blocked || changes.components.some(c=>c.kind!=="added" && !(c.kind==="changed" && permitted(c.key) &&
    !c.fields.some(f=>["x","y","angle","layerId"].includes(f)))) || changes.holes.length) throw Error("违反原有锁定条件 "+changes.lockViolations.join("、"));
  return changes;
}
