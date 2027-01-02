import type { LibraryDevice } from "../cli/libraryLookup.ts";
import type { BoardOverrides } from "./boardMods.ts";
import type { BoardSnapshot } from "../semantic/inspectBoard.ts";
import type { BoardOption } from "./popularBoards.ts";
import { standardConnections, standardMcu } from "./standardPower.ts";
import { routeStandard } from "./standardRouting.ts";

type Point = [number,number];
type Track = {net:string;layer:number;width:number;points:Point[]};
type Pad = [string,number,number,number,number,number,string?,number?,(number|string)[]?];
type Board = {width:number;height:number;layers:number};
const directions:Point[]=[[1,0],[0,1],[-1,0],[0,-1]];

function pinNet(name:string) {
  if (/^(3V3|3\.3V|VDD3P3|VDD)$/.test(name)) return "3V3";
  if (/^(GND|EP|EPAD)$/.test(name)) return "GND";
  return "NC";
}

export function supports3V3(d:LibraryDevice) {
  const supply = d.electricalParams["Voltage - Supply"] ?? "";
  const range = supply.match(/(\d+(?:\.\d+)?)\s*V?\s*[~～–-]\s*(\d+(?:\.\d+)?)\s*V/i);
  return range ? Number(range[1])<=3.3 && Number(range[2])>=3.3 : /(^|\D)3\.3\s*V/i.test(supply);
}

// CLI 4.1.140 实测的固定配套件。焊盘单位 mil，LED 的 1 脚为 K，2 脚为 A。
function pair(id:string,supplierId:string,value:string,name:string,labels:string[],nets:string[],pads:Pad[]) {
  const designator=id.slice(0,-1);
  return {id,supplierId,value,symbol:{name:value,designator,pins:labels.map((s,i)=>i+1+":"+s)},
    footprint:{name,designator,pads,outline:bounds(pads)},pins:{"1":nets[0]!,"2":nets[1]!}};
}
function bounds(pads:Pad[]) {
  return [Math.min(...pads.map(p=>p[1]-p[3]/2))-16,Math.min(...pads.map(p=>p[2]-p[4]/2))-16,
    Math.max(...pads.map(p=>p[1]+p[3]/2))+16,Math.max(...pads.map(p=>p[2]+p[4]/2))+16];
}
const supplies = [
  pair("J1","C9900011099","POWER_IN","CONN-TH_2-1971798-3",["3V3","GND"],["3V3","GND"],
    [["1",-49.211,0,55.118,55.118,31.496],["2",49.209,0,55.118,55.118,31.496]]),
  pair("C1","C3870899","100nF","C0805",["1","2"],["3V3","GND"],
    [["1",-39.37,0,55.512,53.15,0],["2",39.37,0,55.512,53.15,0]]),
  pair("R1","C2126053","1k","R0805",["1","2"],["3V3","LED_A"],
    [["1",-39.37,0,44.588,54.213,0],["2",39.37,0,44.588,54.213,0]]),
  pair("LED1","C9900020303","LED_RED","LED0805-RD_RED",["K","A"],["GND","LED_A"],
    [["1",-39.37,0,39.37,49.213,0],["2",39.37,0,39.37,49.213,0]]),
];

export function libraryPart(device:LibraryDevice,netFor:(name:string,num:string)=>string) {
  const {supplierId,symbol,footprint,footprintTitle}=device;
  const pins=symbol.pins, rawPads=footprint.pads;
  if (!/^C\d{4,}$/.test(supplierId) || symbol.unit!=="10mil" || footprint.unit!=="mil" ||
      !pins?.length || !rawPads?.length || pins.length!==device.pinCount || rawPads.length!==device.padCount ||
      !device.symbolUuid || !device.footprintUuid || !footprintTitle || !device.symbolTitle)
    throw Error("器件库未提供完整的符号和封装，无法生成初版。");
  const nets:Record<string,string>={};
  const body:Point[]=[];
  const schPins=pins.map(({pinNumber:num,pinName:name,x,y,length,rotation})=>{
    const dir=directions[rotation/90];
    if (!dir || !name || !/^\w+$/.test(num) || num in nets || ![x,y,length].every(Number.isFinite) || length<0)
      throw Error("符号引脚信息不完整或编号重复，请核对器件。");
    nets[num]=netFor(name,num);
    body.push([x-dir[0]*length,y-dir[1]*length]);
    // CLI 角度朝外，内联 PIN 从连接点朝向符号体，原理图坐标和长度均用 10 mil。
    return {num,name:name.replace(/[\\/*?"<>|]/g,"_"),x,y,length,rotation:(rotation+180)%360};
  });
  // build.js 逐个分配 elemId，按编号取网络。保留全部同号焊盘，90° 旋转折算到宽高。
  const pads:Pad[]=rawPads.map(({padNumber:n,x,y,width:w,height:h,rotation,shape,layerIds,holeDiameter,holeType,slotSize,plated,polygon})=>{
    const slot=holeType==="SLOT" || !!slotSize;
    if (slot && (!slotSize || !(slotSize.width>0 && slotSize.length>slotSize.width)))
      throw Error("缺少槽孔尺寸，请重新核验 "+supplierId);
    const drill=slot?slotSize!.width:holeDiameter || 0;
    if (!Object.hasOwn(nets,n) || ![x,y,w,h,rotation].every(Number.isFinite) || rotation%90 ||
        !["RECT","OVAL","ELLIPSE","POLYGON"].includes(shape) || (drill ? plated===false || !layerIds?.includes(2) : layerIds?.length!==1 || layerIds[0]!==1))
      throw Error("封装含无法无损转换的焊盘，请核对编号、形状和铜层。");
    const pad:Pad=rotation%180 ? [n,x,y,h,w,drill] : [n,x,y,w,h,drill];
    if (slot || shape!==(drill?"ELLIPSE":"RECT")) pad[6]=shape;
    if (shape==="POLYGON") {
      if (rotation || drill || !Array.isArray(polygon) || polygon.length<9 || polygon.length%2!==1 ||
          !polygon.every((v,i)=>i===2?v==="L":Number.isFinite(v)))
        throw Error(supplierId+" 焊盘 "+n+" 的多边形轮廓未核验。");
      pad[8]=polygon;
    }
    if (slot) {
      const length=slotSize!.length;
      if (length>=Math.max(pad[3],pad[4]) || pad[3]===pad[4]) throw Error("无法核对槽孔方向或尺寸。");
      pad[7]=length;
    }
    return pad;
  });
  if (pins.some(p=>!pads.some(a=>a[0]===p.pinNumber))) throw Error("部分引脚缺少对应焊盘。");
  const xs=body.map(p=>p[0]), ys=body.map(p=>p[1]);
  const outline=bounds(pads);
  const name=device.manufacturerId || device.displayTitle;
  return {id:"U1",name,value:name,verifiedSource:"lceda-cli",supplierId,
    pinoutSource:"LCEDA "+supplierId,pins:nets,
    symbol:{name:device.symbolTitle,designator:"U",raw:true,pins:schPins,graphics:[{type:"RECT",body:{
      dotX1:Math.min(...xs),dotX2:Math.max(...xs),dotY1:Math.min(...ys),dotY2:Math.max(...ys)}}]},
    footprint:{name:footprintTitle,designator:"U",pads,outline}};
}

// 10 mil，Y 向上。A4 上排为供电，下排左侧为主控，右侧上下两区为按键和接口。
function standardSchematic(parts:ReturnType<typeof libraryPart>[],pico:boolean,usbTitle:string) {
  const ids=new Set(parts.map(p=>p.id));
  const place:Record<string,[number,number,number]>={};
  const frames:Record<number,number[]>={};
  const blocks:{title:string;parts:string[];desc?:string}[]=[];
  function block(title:string,rect:number[],positions:Record<string,Point>,desc?:string) {
    const members=Object.keys(positions).filter(id=>ids.has(id));
    for (const id of members) place[id]=[...positions[id]!,0];
    blocks.push({title,parts:members,desc});
    frames[blocks.length]=rect;
  }
  // RP2040 的符号上下引脚跨度为 400，额外留出标题与说明行。
  const dy=pico?120:0;
  block("1. "+usbTitle+(ids.has("D1")?" 供电与保护":" 供电"),[60,485+dy,450,765+dy],{
    USB1:[180,610+dy], R_CC1:[360,680+dy], R_CC2:[360,610+dy], D1:[360,540+dy],
  });
  block("2. 5V 转 3.3V 稳压"+(ids.has("LED_PWR")?"与电源指示":""),[470,485+dy,1110,765+dy],{
    U_REG:[610,610+dy], C_IN1:[830,680+dy], C_IN2:[830,610+dy], C_OUT1:[1010,680+dy], C_OUT2:[1010,610+dy],
    R_PWR:[830,540+dy], LED_PWR:[1010,540+dy], C_BST:[610,695+dy], L1:[610,535+dy],
  });
  block("3. 主控核心与去耦",[60,60,545,465+dy],{
    U1:pico?[300,300]:[230,240], C_MCU:[450,240], C_MCU1:[450,360], C_MCU2:[450,280],
    C_MCU3:[450,200], C_MCU4:[450,120],
  },pico?"仅放置主控，多电源域、Flash 和时钟未接":undefined);
  block("4. 复位与下载按键",[565,pico?490:270,1110,465+dy],{
    R_EN:[660,390], R_NRST:[660,390], C_EN:[840,390], C_NRST:[840,390], SW_RST:[1020,390],
    R_BOOT:[660,320], R_BOOT0:[660,320], SW_BOOT:[1020,320],
  },pico?"当前模板未配置复位与下载按键":undefined);
  block("5. 调试与扩展接口",[565,pico?375:60,1110,pico?470:250],{
    J_PWR:[680,140], J_IO:[860,140], J_UART:[1040,140], J_SWD:[680,140],
    R_PC13:[840,140], LED_PC13:[1020,140],
  },pico?"当前模板未配置调试与扩展接口":undefined);

  if(ids.has("SW_USER1")) block("6. 用户按键 · J_IO 共用输入",[60,785,1110,920],{
    R_USER1:[185,840],SW_USER1:[385,840],R_USER2:[640,840],SW_USER2:[860,840],
  });
  return {blocks,sch:{place,frames,dashedFrames:true,labelAtEnd:true,...schematicLinks(parts,place)}};
}

export function schematicLinks(parts:ReturnType<typeof libraryPart>[],place:Record<string,[number,number,number]>) {
  const wires=[],flags=[];
  for (const part of parts) {
    const [x,y]=place[part.id]!;
    // 水平引脚的外侧留出一行文字高度，避免符号边线穿过名称。
    const body=part.symbol.graphics[0]!.body;
    if (part.symbol.pins.every(p=>p.rotation%180===0)) {
      body.dotY1-=7;
      body.dotY2+=7;
      if (body.dotX1===body.dotX2) body.dotX2+=35;
    }
    for (const p of part.symbol.pins) {
      const net=part.pins[p.num]!;
      if (net==="NC") continue;
      // 同页短线的 NET 标签向外对齐，不在相邻引脚上堆叠电源符号。
      const [dx,dy]=directions[p.rotation/90]!;
      const at=[x+p.x-dx*20,y+p.y-dy*20];
      wires.push({net,points:[[x+p.x,y+p.y],at]});
      if (part.symbol.pins.length===2 && ["+5V","+3V3","GND"].includes(net))
        flags.push({net,at,kind:net==="GND"?"down":"up"});
    }
  }
  return {wires,flags};
}

function standardStarter(device:LibraryDevice,board:Board,companions:LibraryDevice[],mods:BoardOverrides,previous?:BoardSnapshot) {
  const connections=standardConnections(device,companions,board,mods);
  // 基准工程中的已放置实例优先，扩板不再整体平移。新件参照原 USB 高度。
  if(previous) {
    const byRef=new Map(previous.components.map(c=>[c.designator,c]));
    const oldY=byRef.get("USB1")?.y, newY=connections.find(c=>c.id==="USB1")!.place[1];
    if(oldY===undefined) throw Error("无法确定原工程的定位基准。");
    for(const c of connections) {
      const prev=byRef.get(c.id);
      const migrating=mods.regulator==="AP63203" && byRef.get("U_REG")?.properties.key.supplierId!=="C780769";
      if(c.id==="L1" && prev?.angle===90 && !mods.cooling) c.place[2]=90;
      if(prev && prev.properties.key.supplierId===c.device.supplierId && !(migrating && /^C_IN[12]$/.test(c.id)) &&
        !(c.id==="L1" && prev.angle===90 && mods.cooling)) {
          if(prev.x===undefined || prev.y===undefined || prev.layerId!==1 || ((prev.angle??0)-c.place[2])%360!==0)
          throw Error(c.id+" 的位置、图层或角度不支持无损继承。");
        c.place=[prev.x,prev.y,c.place[2]];
      } else c.place[1]+=oldY-newY;
    }
  }
  const micro=mods.usbConnector==="micro-usb";
  const usbTitle=micro?"Micro-USB 5P":"USB Type-C";
  const place:Record<string,number[]>={};
  const refPositions:Record<string,Point>={};
  const offsetY=connections.find(c=>c.id==="USB1")!.place[1]-740;
  const silk=[
    {text:micro?"MICRO-USB":"TYPE-C",x:175,y:1000+offsetY,origin:4},
    {text:mods.regulator==="AP63203"?"AP63203 3V3":"AMS1117-3.3",x:850,y:1100+offsetY,origin:4},
  ];
  if (mods.name) silk.push({text:mods.name,x:640,y:120,origin:4});
  const parts=connections.map(({device:d,id,pins,value,place:position})=>{
    const p=libraryPart(d,(_,num)=>pins[num]!);
    const safe=(s:string)=>s.replace(/[^\w.\u4e00-\u9fff-]/g,"_");
    p.symbol.name=safe(p.symbol.name);
    p.symbol.designator=p.footprint.designator=id.split("_")[0]!.replace(/\d+$/,"");
    place[id]=position;
    return {...p,id,value:safe(value),name:safe(p.name)};
  });
  for (const [i,part] of parts.entries()) {
    const [px,py,angle]=connections[i]!.place;
    // 位号避开焊盘。模组中心有多块散热地，排针右侧留给引脚标签。
    const top=Math.max(...part.footprint.pads.map(([,a,b,w,h])=>angle ? a+w/2 : b+h/2));
    refPositions[part.id]=part.id==="U_REG" && mods.regulator==="AP63203" ? [px-165,py] : part.id==="USB1" ? [px-40,py] :
      part.id.startsWith("J_") ? [px-125,py] : [px,py+top+52];
    if (part.id==="U1" && device.supplierId==="C3013945")
      silk.push({text:"ESP32-S3",x:px,y:py+195,origin:4});
    if (part.id.startsWith("SW_"))
      silk.push({text:part.id.slice(3),x:px,y:py-175,origin:4});
    if (part.id.startsWith("J_")) {
      for (const [n,a,b] of part.footprint.pads) {
        silk.push({text:part.pins[n]!,x:px+(angle?-b:a)+60,y:py+(angle?a:b),origin:3});
      }
    }
  }
  const expected=parts.map(p=>({id:p.id,pins:p.pins,padCount:p.footprint.pads.length}));
  const note=usbTitle+" 5V → "+(mods.regulator==="AP63203"?"AP63203 3.3V 同步降压":"AMS1117-3.3")+"。"+({
    C3013945:"原生 USB、复位、BOOT 和 GPIO 排针已接，需外接天线。",
    C2973652:"复位、BOOT 和 GPIO 排针已接，下载需外接 3.3 V USB 转串口。",
    C8734:"SWD、复位、BOOT0 和 PC13 指示灯已接，采用内部 HSI，未装外部晶振。",
    C2961140:"仅完成电源树，RP2040 多电源域、Flash 和时钟未接，不能启动。",
  }[device.supplierId]);
  return {device,companions,expected,note,raw:JSON.stringify({name:mods.name ?? "MCU_"+device.supplierId,board,parts,
    ...standardSchematic(parts,device.supplierId==="C2961140",usbTitle),pcb:{place,silk,refPositions,...routeStandard(connections,board,previous)}})};
}

export function mcuStarter(device:LibraryDevice,board:Board,companions?:LibraryDevice[],mods:BoardOverrides={},previous?:BoardSnapshot) {
  if (standardMcu(device.supplierId) && companions) return standardStarter(device,board,companions,mods,previous);
  const layoutOnly=["C8734","C2961140"].includes(device.supplierId);
  const chip=libraryPart(device,layoutOnly ? ()=>"NC" : pinNet);
  const {pins:nets,footprint:{pads,outline},supplierId}=chip;
  const pins=device.symbol.pins!;
  if (!layoutOnly && (!Object.values(nets).includes("3V3") || !Object.values(nets).includes("GND") ||
      (!pins.some(p=>p.pinName==="3V3" || p.pinName==="3.3V" || p.pinName==="VDD3P3") && !supports3V3(device)) ||
      (device.electricalParams["Voltage - Supply"] && !supports3V3(device))))
    throw Error("还不能确认这颗芯片的 3.3 V 电源和地脚，请核对供电或换个料号。");
  const wires=[
    {net:"3V3",points:[[180,360],[100,360],[100,260],[180,260]]},
    {net:"3V3",points:[[100,260],[100,160],[130,160]]},
    {net:"GND",points:[[220,360],[300,360],[300,260],[220,260]]},
    {net:"GND",points:[[300,260],[300,160],[270,160]]},
    {net:"LED_A",points:[[170,160],[230,160]]},
  ];
  const flags=[];
  for (const p of pins) {
    const net=nets[p.pinNumber]!;
    if (net==="NC") continue;
    const [dx,dy]=directions[p.rotation/90]!, x=600+p.x, y=260+p.y;
    const offset=net==="3V3" ? 90 : 50;
    const at=[x+dx*offset,y+dy*offset];
    wires.push({net,points:[[x,y],at]});
    flags.push({net,at,kind:net==="3V3" ? "up" : "down"});
  }
  const sch={place:{J1:[200,360,0],C1:[200,260,0],R1:[150,160,0],LED1:[250,160,180],U1:[600,260,0]},wires,flags};
  const [left,bottom,right,top]=outline as [number,number,number,number];
  const {width,height}=board;
  if (board.layers!==2 || width<right-left+670 || height<Math.max(500,top-bottom+100))
    throw Error("当前板框或层数放不下这套布局，请改用更大的双层板。");
  const ux=Math.round((width+520-left-right)/2), uy=Math.round((height-top-bottom)/2);
  const cx=Math.round(ux+left-110), jx=Math.round((cx-120)/2);
  const power=pads.find(p=>nets[p[0]]==="3V3");
  const y=Math.max(340,Math.min(height-180,uy+(power?.[2] ?? 0))), ly=y-240;
  const place={U1:[ux,uy,0],J1:[jx,y+49.211,90],C1:[cx,y+39.37,90],R1:[jx+160,ly,180],LED1:[jx-40,ly,0]};
  const tracks:Track[]=[];
  function trace(net:string,...points:Point[]) {
    tracks.push({net,layer:1,width:16,points});
  }
  trace("3V3",[jx,y],[jx+199.37,y],[cx,y]);
  trace("3V3",[jx+199.37,y],[jx+199.37,ly]);
  trace("LED_A",[jx+120.63,ly],[jx-.63,ly]);
  trace("GND",[jx-79.37,ly],[jx-110,ly],[jx-110,y+98.42],[jx,y+98.42],[cx,y+78.74]);
  // 从 C1 接到电源脚，逐个连接同网最近的实体焊盘。所有铜线再由本地及官方 DRC 检查。
  for (const net of ["3V3","GND"]) {
    const connected:Point[]=[[cx,net==="3V3" ? y : y+78.74]];
    const remaining:Point[]=pads.filter(p=>nets[p[0]]===net).map(p=>[ux+p[1],uy+p[2]]);
    while (remaining.length) {
      let start=connected[0]!, index=0, best=Infinity;
      for (const a of connected) remaining.forEach((b,i)=>{
        const distance=Math.abs(a[0]-b[0])+Math.abs(a[1]-b[1]);
        if (distance<best) {best=distance;start=a;index=i;}
      });
      const end=remaining.splice(index,1)[0]!;
      // 左右两排焊盘从水平方向进入，避免沿着一列未接脚走线。
      const bend:Point=end[0]>ux+right-90 ? [start[0],end[1]] : [end[0],start[1]];
      if (best) trace(net,start,...(start[0]!==end[0] && start[1]!==end[1] ? [bend] : []),end);
      connected.push(end);
    }
  }
  const parts=[chip,...supplies];
  const expected=parts.map(p=>({id:p.id,pins:p.pins,padCount:p.footprint.pads.length}));
  const note=layoutOnly ? "主控仅放置，电源入口已接指示灯，芯片供电和外围待核对。" : "已接电源和地，外围和 GPIO 待按手册补充。";
  return {device,expected,note,raw:JSON.stringify({name:"MCU_"+supplierId,board,parts,sch,pcb:{place,tracks}})};
}

// 4.1.140 系统库实测配套件，坐标、尺寸、孔径均为 mil。
function passive(id:string,tht:boolean,net1:string,net2:string) {
  const cap=id==="C1", timing=id==="R2", led=id==="LED1";
  const [code,title,x,w,h,hole]:[string,string,number,number,number,number]=tht ?
    cap ? ["C454406","CAP-TH_L5.9-W4.2-P5.08-D0.5",100,62.992,62.992,35.434] :
    led ? ["C9900011189","LED-TH_BD4.0-P2.50-RD_RED",49.21,65,65,35.434] :
    [timing?"C714085":"C714068","RES-TH_BD3.2-L9.0-P13.00-D0.5"+(timing?"":"_1K"),255.91,74,74,35.434] :
    cap ? ["C377778","C0805",39.37,55.512,53.15,0] :
    led ? ["C9900020303","LED0805-RD_RED",39.37,39.37,49.213,0] :
    [timing?"C478884":"C2126053","R0805",39.37,44.588,54.213,0];
  return pair(id,code,cap?"10uF":led?"LED_RED":timing?"100k":"1k",title,led?["K","A"]:["1","2"],[net1,net2],
    [["1",-x,0,w,h,hole],["2",x,0,w,h,hole]]);
}

export function presetStarter(p:BoardOption,device:LibraryDevice,board:Board,companions?:LibraryDevice[]) {
  if (device.supplierId!==p.chipQuery || !device.symbol.pins?.length || !device.footprint.pads?.length)
    throw Error("所选方案的料号、引脚或焊盘未核实。");
  const socket=p.id.endsWith("-socket"),timer=p.id.startsWith("timer");
  if (!socket && !timer && !p.id.startsWith("light")) return mcuStarter(device,board,companions);
  const tht=p.assemblyMode==="tht",power=p.voltage===5?"5V":"3V3";
  const input=pair("J1","C9900011099","POWER_IN",supplies[0]!.footprint.name,[power,"GND"],[power,"GND"],supplies[0]!.footprint.pads);
  const r=passive(timer?"R3":"R1",tht,"LED_A",timer?"OUT":power);
  const led=passive("LED1",tht,"GND","LED_A");
  if (!timer && !socket && (device.footprintTitle!==led.footprint.name ||
      !device.symbol.pins.some(pin=>pin.pinNumber==="2" && pin.pinName==="A") ||
      !device.symbol.pins.some(pin=>pin.pinNumber==="1" && ["C","K"].includes(pin.pinName))))
    throw Error("指示灯封装或极性与所选方案不符。");
  const parts:(typeof input | ReturnType<typeof libraryPart>)[]=[input,r,led];
  const place:Record<string,number[]>={},schPlace:Record<string,number[]>={};
  const tracks:Track[]=[];
  const trace=(net:string,...points:Point[])=>tracks.push({net,layer:1,width:14,points});
  const x=Math.round(board.width/2),y=Math.round(board.height/2);
  const half=(part:typeof input)=>part.footprint.pads[1]![1];
  let note="已接供电入口、限流电阻和指示灯。";
  if (timer) {
    const nets:Record<string,string>={GND:"GND",TRIG:"RC",OUT:"OUT",RESET:power,CONT:"NC",THRES:"RC",DISCH:"DIS",VCC:power};
    const chip=libraryPart(device,name=>nets[name] ?? "NC");
    const ra=passive("R1",tht,power,"DIS"),rb=passive("R2",tht,"DIS","RC"),cap=passive("C1",tht,"GND","RC");
    parts.push(chip,ra,rb,cap);
    const u=tht?50:25,h=tht?150:108.97;
    const a=x-u,b=x+u,left=x-3*u,right=x+3*u,lo=y-h,hi=y+h;
    const row=y+330,j=x-765,c=y-320,out=y-525;
    if (chip.footprint.pads.length!==8 || ["GND","RC","OUT",power,"NC","RC","DIS",power].some((net,i)=>chip.pins[i+1]!==net) ||
        chip.footprint.pads.some(([n,px,py])=>px!==[-3,-1,1,3,3,1,-1,-3][+n-1]!*u || py!==(Number(n)<5?-h:h)))
      throw Error("555 封装或引脚与布局不符，需重新核对。");
    Object.assign(place,{U1:[x,y,0],J1:[j,y,270],R1:[a-80-half(ra),row,0],R2:[a+80+half(rb),row,0],
      C1:[a-100-half(cap),c,0],R3:[b-half(r),out,0],LED1:[b-2*half(r)-110-half(led),out,0]});
    const ra1=a-80-2*half(ra),rb2=a+80+2*half(rb),g=a-100-2*half(cap);
    trace(power,[j,y+49.211],[j,hi],[left,hi]);
    trace(power,[ra1,hi],[ra1,row],[ra1,row+140],[x+700,row+140],[x+700,lo],[right,lo]);
    trace("DIS",[a-80,row],[a,row],[a+80,row]);
    trace("DIS",[a,row],[a,hi]);
    trace("RC",[rb2,row],[rb2,hi+85],[b,hi+85],[b,hi],[b,y],[a,y],[a,lo],[a,c],[a-100,c]);
    trace("OUT",[b,lo],[b,out]);
    trace("LED_A",[b-2*half(r),out],[b-2*half(r)-110,out]);
    trace("GND",[j,y-49.209],[j,lo],[left,lo]);
    trace("GND",[g,lo],[g,c]);
    trace("GND",[j,lo],[j,out],[b-2*half(r)-110-2*half(led),out]);
    note="按 555 无稳态闪灯电路布局，闪烁周期和外围仍需实测。";
  } else {
    const row=socket?y:Math.round(y*.7),jx=x+half(r)+100;
    Object.assign(place,{J1:[jx,row+200,180],R1:[x,row,0],LED1:[x-half(r)-110-half(led),row,0]});
    const g=x-half(r)-110-2*half(led);
    trace(power,[jx+49.211,row+200],[jx+49.211,row],[x+half(r),row]);
    trace("LED_A",[x-half(r),row],[x-half(r)-110,row]);
    trace("GND",[jx-49.209,row+200],[g,row+200],[g,row]);
    if (socket) {
      const header=libraryPart(device,()=>"NC");
      if (header.footprint.pads.length!==20 || header.footprint.pads.some(([, , , , ,drill])=>!drill))
        throw Error("未核实直插排母封装。");
      header.footprint.designator=header.symbol.designator="J";
      parts.push({...header,id:"J2"},{...header,id:"J3"});
      const spacing=p.id.startsWith("esp")?1000:p.id.startsWith("pico")?700:600;
      place.J2=[x,y-spacing/2,0];place.J3=[x,y+spacing/2,0];
      note="电源入口仅接指示灯，两排排母未接线，需按实际核心板核对排距和脚序。";
    }
  }
  const wires=[],flags=[];
  for (const [i,part] of parts.entries()) {
    const sx=180+Math.floor(i/3)*300,sy=600-i%3*200;
    schPlace[part.id]=[sx,sy,0];
    for (const pin of part.symbol.pins) {
      const num=typeof pin==="string"?pin.split(":")[0]!:pin.num;
      const net=(part.pins as Record<string,string>)[num]!;
      if (net==="NC") continue;
      const {x,y,rotation}=typeof pin==="string"?{x:num==="1"?-20:20,y:0,rotation:num==="1"?0:180}:pin;
      const dx=rotation===0?-1:1,at=[sx+x+dx*(30+Number(num)*10),sy+y];
      wires.push({net,points:[[sx+x,sy+y],at]});
      flags.push({net,at,kind:net==="GND"?"down":"up"});
    }
  }
  const expected=parts.map(part=>({id:part.id,pins:part.pins,padCount:part.footprint.pads.length}));
  return {device,expected,note,raw:JSON.stringify({name:p.id.replaceAll("-","_"),board,parts,
    sch:{place:schPlace,wires,flags},pcb:{place,tracks}})};
}
