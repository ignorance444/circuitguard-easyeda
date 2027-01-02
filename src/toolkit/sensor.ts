import type {BoardSnapshot} from "../semantic/inspectBoard.ts";
import type {PartEdit,SensorWish} from "../wish/wishParser.ts";
import type {LibraryDevice} from "../cli/libraryLookup.ts";

// 只为核对过厂家手册、库引脚和封装的型号提供接线规则。NC 和 EP 都必须保持无网络。
export const sensors=[
  {model:"AHT20",code:"C2757850",mpn:"AHT20",address:"0x38",supply:"2.2V~5.5V",
   footprint:"SENSOR-SMD_L3.0-W3.0-P1.00-BR",pins:["NC","VDD","SCL","SDA","GND","NC"],
   cap:{code:"C440198",mpn:"GRM21BR61H106KE43L",value:"10uF",footprint:"C0805"}},
  {model:"HDC1080",code:"C82227",mpn:"HDC1080DMBR",address:"0x40",supply:"2.7V~5.5V",
   footprint:"SENSOR-SMD_HDC1080DMBR",pins:["SDA","GND","NC","NC","VDD","SCL","EP"],
   cap:{code:"C14663",mpn:"CC0603KRX7R9BB104",value:"100nF",footprint:"C0603"}}
] as const;

type Profile=typeof sensors[number];
type Bus={SDA:string;SCL:string};
function wiring(profile:Profile,bus:Bus){
  const nets={...bus,VDD:"+3V3",GND:"GND",NC:"NC",EP:"NC"};
  return Object.fromEntries(profile.pins.map((name,i)=>[String(i+1),nets[name]]));
}

function boardParts(b:BoardSnapshot){
  return b.components.map(c=>{
    const pads=b.pads.filter(p=>p.componentId===c.id);
    const net=(id:number)=>pads.find(p=>p.padNumber===String(id))?.net;
    return {ref:c.designator!,code:c.properties.key.supplierId,pads,net,value:c.properties.key.value};
  });
}

function pullValue(p:ReturnType<typeof boardParts>[number]){
  if(p.code==="C119429" && /^4\.7kΩ?$/i.test(p.value??""))return "4.7 kΩ";
  if(p.code==="C119427" && /^3\.3kΩ?$/i.test(p.value??""))return "3.3 kΩ";
}

export function planSensor(b:BoardSnapshot,wish:SensorWish){
  const parts=boardParts(b);
  const nets=new Set(b.pads.map(p=>p.net));
  if(!nets.has("+3V3") || !nets.has("GND"))throw Error("未识别到 +3V3 和 GND，请先确认传感器电源。");
  const esp=parts.find(p=>p.code==="C3013945" && p.ref==="U1" && p.net(2)==="+3V3" &&
    p.net(4)==="IO4" && p.net(5)==="IO5");
  const header=parts.find(p=>p.ref==="J_IO" && p.code==="C5116483" && p.net(1)==="IO4" && p.net(2)==="IO5");
  const dedicated=nets.has("SDA") && nets.has("SCL");
  if(!dedicated && (!esp || !header || nets.has("SDA") || nets.has("SCL")))
    throw Error("没有找到可核验的 I²C 总线。请先提供 SDA、SCL 和 3.3 V 接口，或打开配有 J_IO 的 ESP32-S3 标准板。");
  const bus:Bus=dedicated?{SDA:"SDA",SCL:"SCL"}:{SDA:"IO4",SCL:"IO5"};
  const lines=Object.values(bus),used=new Set<string>(),pulls=new Map<string,string>();
  let host=false;
  const headers:string[]=[];
  for(const p of parts){
    if(!p.pads.some(pad=>lines.includes(pad.net??"")))continue;
    if(!dedicated && (p===esp || p===header)){host=true;continue;}
    if((p.code==="C718241" || p.code==="C2883729") && p.net(1)==="+3V3" && p.net(2)==="GND" && p.net(3)===bus.SDA && p.net(4)===bus.SCL){
      headers.push(p.ref);host=true;continue;
    }
    if(pullValue(p) && p.pads.length===2 &&
      p.pads.some(pad=>pad.net==="+3V3")){
      const line=p.pads.find(pad=>lines.includes(pad.net??""))!.net!;
      if(pulls.has(line))throw Error(line+" 已有多组上拉，请先核对等效阻值。");
      pulls.set(line,p.ref);continue;
    }
    let address:string|undefined;
    const profile=sensors.find(s=>s.code===p.code);
    if(profile && Object.entries(wiring(profile,bus)).every(([n,v])=>(p.net(Number(n))||"NC")===v))address=profile.address;
    if(p.code==="C411624" && p.net(5)===bus.SDA && p.net(6)===bus.SCL && p.net(8)==="+3V3" && p.net(4)==="GND"){
      const bits=[3,2,1].map(p.net);
      if(bits.every(n=>n==="GND" || n==="+3V3"))
        address="0x"+(0x50+parseInt(bits.map(n=>n==="GND"?"0":"1").join(""),2)).toString(16);
    }
    if(!address)throw Error(p.ref+" 已占用 "+lines.join("/")+"，无法确认接线或地址，请先核对该器件。");
    if(used.has(address))throw Error("现有 I²C 地址冲突 "+address+"，请先排除冲突。");
    used.add(address);
  }
  if(!host)throw Error("未找到已核验的 I²C 主控或外接主控接口。");
  if(!wish.another && !wish.model && sensors.some(s=>used.has(s.address)))
    throw Error("这条总线上已有温湿度传感器。如需第二颗，请说「再加一个温湿度传感器」。");
  const profile=sensors.find(s=>(!wish.model || s.model===wish.model) && !used.has(s.address));
  if(!profile)throw Error((wish.model??"候选传感器")+" 的 I²C 地址已占用，不能重复挂接。");
  const refs=new Set(parts.map(p=>p.ref));
  function next(prefix:string){
    let i=1;
    while(refs.has(prefix+i))i++;
    refs.add(prefix+i);return prefix+i;
  }
  const ref=next("U"),cap=next("C");
  const edits:PartEdit[]=[
    {op:"add",ref,code:profile.code,pins:wiring(profile,bus)},
    {op:"add",ref:cap,code:profile.cap.code,pins:{"1":"+3V3","2":"GND"}}
  ];
  const added:string[]=[];
  for(const line of lines)if(!pulls.has(line)){
    const id=next("R");
    edits.push({op:"add",ref:id,code:"C119429",pins:{"1":"+3V3","2":line}});
    pulls.set(line,id);added.push(id);
  }
  const links=dedicated?"复用 "+headers.join("、")+" 的 3 脚 SDA 和 4 脚 SCL":"SDA 接 GPIO4，SCL 接 GPIO5";
  const resistors=lines.map(line=>{
    const id=pulls.get(line)!;
    const existing=parts.find(p=>p.ref===id);
    return id+" "+(existing?pullValue(existing):"4.7 kΩ");
  });
  const summary="选用 **"+profile.model+"**（"+ref+"），3.3 V I²C，七位地址 **"+profile.address+
    "**。"+(used.size?"板上已用 "+[...used].join("、")+"。":"")+cap+" 为 "+profile.cap.value.replace("u","µ")+" 去耦电容。"+
    "\n\n"+links+"。上拉 "+resistors.join("、")+
    (added.length?"，本次补齐 "+added.join("、"):" 沿用原板")+"。"+
    (dedicated?"请核对外接主控的电平和地址。":"请在固件中指定 GPIO4 为 SDA、GPIO5 为 SCL，并确认 J_IO 外接设备兼容。");
  return {profile,ref,cap,bus,edits,summary};
}
export type SensorPlan=ReturnType<typeof planSensor>;

export function verifySensorPart(plan:SensorPlan,d:LibraryDevice){
  const s=plan.profile;
  const cap=s.cap;
  const chip=d.supplierId===s.code;
  const names:readonly string[]=chip?s.pins:["1","2"];
  const ok=chip?d.manufacturerId===s.mpn && d.footprintTitle===s.footprint && d.electricalParams?.["Voltage - Supply"]===s.supply:
    d.supplierId===cap.code?d.manufacturerId===cap.mpn && d.footprintTitle===cap.footprint && d.attributes?.Value===cap.value:
    d.supplierId==="C119429" && d.manufacturerId==="MF1/2W-4.7KΩ±1% T" && d.attributes?.Value==="4.7kΩ";
  if(!ok || d.pinCount!==names.length || d.padCount!==names.length ||
    !names.every((name,i)=>d.symbol.pins?.some(p=>p.pinNumber===String(i+1) && p.pinName===name)))
    throw Error(d.supplierId+" 的型号、参数、引脚或封装与已核对的接线方案不符。");
}

export function sensorDistance(b:BoardSnapshot,plan:Pick<SensorPlan,"ref"|"cap">){
  const vdd=(ref:string)=>b.pads.find(p=>p.componentId===b.components.find(c=>c.designator===ref)?.id && p.net==="+3V3");
  const a=vdd(plan.ref),c=vdd(plan.cap);
  if(!a || !c || !("x" in a) || !("x" in c))throw Error("无法定位传感器去耦电源焊盘。");
  const mm=Math.hypot(a.x-c.x,a.y-c.y)*.0254;
  if(!(mm<=4))throw Error("传感器与去耦电源焊盘距离超过 4 mm，请留出相邻空间。");
  return mm;
}

// 从实际 PCB 查找器件和去耦，检查连续改版、手动移除电容或误接保留脚的情况。
export function inspectSensors(b:BoardSnapshot){
  const parts=boardParts(b);
  const seen=new Set<string>(),caps=new Set<string>();
  return parts.flatMap(p=>{
    const s=sensors.find(v=>v.code===p.code);
    if(!s)return [];
    const issues:string[]=[];
    const esp=p.net(s.pins.findIndex(n=>n==="SDA")+1)==="IO4";
    const bus:Bus=esp?{SDA:"IO4",SCL:"IO5"}:{SDA:"SDA",SCL:"SCL"};
    const key=bus.SDA+s.address;
    if(seen.has(key))issues.push(s.address+" 地址冲突");
    seen.add(key);
    for(const [pin,net] of Object.entries(wiring(s,bus))){
      if(!p.pads.some(pad=>pad.padNumber===pin) || (p.net(Number(pin))||"NC")!==net)
        issues.push(p.ref+"."+pin+" 应为 "+net);
    }
    for(const n of Object.values(bus)){
      const pulls=parts.filter(r=>pullValue(r) && r.pads.some(v=>v.net===n) && r.pads.some(v=>v.net==="+3V3"));
      if(pulls.length!==1)issues.push(n+" 的上拉未确认");
    }
    const candidates=parts.flatMap(c=>{
      if(c.code!==s.cap.code || caps.has(c.ref) || !c.pads.some(v=>v.net==="GND"))return [];
      try{return [{ref:c.ref,mm:sensorDistance(b,{ref:p.ref,cap:c.ref})}];}catch{return [];}
    }).sort((a,b)=>a.mm-b.mm);
    const cap=candidates[0];
    if(!cap)issues.push(p.ref+" 附近未找到匹配的 "+s.cap.value+" 去耦电容");
    else caps.add(cap.ref);
    const pins=s.pins.map((name,i)=>(i+1)+" "+name+" → "+(p.net(i+1)||"悬空"));
    return [{ref:p.ref,model:s.model,address:s.address,issues,pins,cap,
      detail:p.ref+" "+s.model+" · "+s.address+(cap?" · "+cap.ref+" "+s.cap.value.replace("u","µ")+"，电源焊盘间距 "+cap.mm.toFixed(2)+" mm":"")}];
  });
}
