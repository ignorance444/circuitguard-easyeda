import type { BoardOverrides } from "./boardMods.ts";
import type { LibraryDevice } from "../cli/libraryLookup.ts";

// 仅为精确检索条件。脚序、尺寸、属性均由同一轮 CLI 详情和几何提供。
export const standardIds = ["C165948","C2891839","C2980403","C23186","C25804","C21190",
  "C440198","C14663","C21262538","C84256","C5116483"];
export const microUsbId="C2688802";
export function companionIds(mods:BoardOverrides) {
  const micro=mods.usbConnector==="micro-usb";
  const ids=standardIds.filter(id=>!(micro && ["C165948","C23186"].includes(id)) &&
    !(mods.tvs===false && id==="C2980403"));
  if (mods.regulator==="AP63203") ids.splice(ids.indexOf("C2891839"),1,"C780769","C6808101","C97972");
  if (micro) ids.push(microUsbId);
  if (mods.regulator==="ME6211") ids.push("C82942");
  return ids;
}
export const standardMcu = (id:string)=>["C3013945","C2973652","C8734","C2961140"].includes(id);
type Pin = NonNullable<LibraryDevice["symbol"]["pins"]>[number];
type Placement = [number,number,number];
export type Connection = {id:string;device:LibraryDevice;pins:Record<string,string>;place:Placement;value:string};
const ground="GND", supply="+3V3", input="+5V";
const clean = (s:string)=>s.trim().toUpperCase().replace(/[\s_]/g,"");

function requireNets(c:Connection, counts:Record<string,number>) {
  for (const [net,count] of Object.entries(counts)) {
    if (Object.values(c.pins).filter(n=>n===net).length!==count)
      throw Error(c.id+" 的 "+net+" 引脚未核实，请检查 "+c.device.supplierId+" 的引脚名称和数量。");
  }
}

export function standardConnections(chip:LibraryDevice, devices:LibraryDevice[], board:{width:number;height:number;layers:number},mods:BoardOverrides={}) {
  const {supplierId}=chip;
  const buttons=mods.userButtons??0;
  if (![0,1,2].includes(buttons) || buttons && supplierId!=="C3013945")
    throw Error("仅 ESP32-S3 标准版支持一至两个用户按键，未生成不完整工程。");
  const s3=supplierId==="C3013945", stm=supplierId==="C8734", pico=supplierId==="C2961140";
  const catalog=new Map([chip,...devices].map(d=>[d.supplierId,d]));
  const parts:Connection[]=[];
  function add(id:string,code:string,count:number,place:Placement,net:(name:string,pin:Pin)=>string,value?:string) {
    const device=catalog.get(code);
    if (!device || device.pinCount!==count || device.symbol.pins?.length!==count ||
        !device.footprint.pads?.length || device.unmappedPinNumbers?.length ||
        device.footprint.pads.length!==(id==="U1" ? (s3?49:stm?48:pico?57:47) : count))
      throw Error(id+" 的 "+code+" 引脚或封装未完整核验。");
    const pins=Object.fromEntries(device.symbol.pins.map(p=>[p.pinNumber,net(clean(p.pinName),p)]));
    const c={id,device,pins,place,value:value || device.manufacturerId || device.displayTitle};
    parts.push(c);
    return c;
  }
  if (!standardMcu(supplierId)) throw Error("该主控暂无已定义的标准模板。");
  if (board.layers!==2 || board.width<3100 || board.height<1940)
    throw Error("标准电源和外围需要至少 80×50 mm 双层板。");
  // 以 80×50 mm 布局为整体平移，保持 USB 在左边、模组与排针间的出线通道不变。
  // WROOM-32E 的板载天线仍靠上边缘，其余模板垂直居中。对齐 4 mil 布线栅格。
  const offsetY=Math.floor((board.height-1969)/(s3 || stm || pico ? 8 : 4))*4;
  const gpio=s3?["IO4","IO5","IO6","IO7"]:["IO32","IO33","IO25","IO26"];
  const debug=stm?["PA13","PA14","PC13","BOOT0","NRST"]:["EN","IO0","RXD0","TXD0",...gpio];
  const u=add("U1",supplierId,s3?41:stm?48:pico?57:39,[2050,stm?1100:1324,0],name=>{
    if (pico) return "NC"; // 多电源域未核实，禁止把 DVDD 接到 3V3。
    if (stm) {
      if (/^(VBAT|VDDA|VDD\d*)$/.test(name)) return supply;
      if (/^(VSSA|VSS\d*)$/.test(name)) return ground;
      name=name.split(/[-/(]/)[0]!;
    }
    if (name==="3V3" || name==="3.3V") return supply;
    if (name==="GND") return ground;
    if (s3 && name==="IO19") return "USB_DN";
    if (s3 && name==="IO20") return "USB_DP";
    if (stm && name==="PA13") return "SWDIO";
    if (stm && name==="PA14") return "SWCLK";
    return debug.includes(name)?name:"NC";
  });
  if (!pico) {
    requireNets(u,{[supply]:stm?5:1,GND:stm?4:s3?3:4,...(stm?
      {SWDIO:1,SWCLK:1,PC13:1,BOOT0:1,NRST:1}:
      {EN:1,IO0:1,RXD0:1,TXD0:1,...Object.fromEntries(gpio.map(g=>[g,1])),...(s3?{USB_DN:1,USB_DP:1}:{})})});
    if (!stm && u.device.footprint.pads!.filter(p=>u.pins[p.padNumber]===ground).length!==(s3?11:12))
      throw Error("模组散热地焊盘未完整核验。");
  }

  if (mods.usbConnector==="micro-usb") {
    const names=["VBUS","D-","D+","ID","GND","EH","EH","EH","EH"];
    const usb=add("USB1",microUsbId,9,[125,740,270],(name,p)=>{
      if (names[Number(p.pinNumber)-1]!==name) throw Error("Micro-USB 引脚定义变化，请核对 "+microUsbId);
      if (name==="VBUS") return input;
      if (name==="GND" || name==="EH") return ground;
      if (!s3 || name==="ID") return "NC";
      return name==="D-"?"USB_DN":"USB_DP";
    });
    const {footprint,mountingHoles:holes,datasheetUrl}=usb.device;
    // 4.1.140 该卧贴件的焊尾朝 +Y，旋转 270° 后插口朝左，焊尾朝板内。
    if (!datasheetUrl || !holes || holes.length!==2 ||
        ![-78.74,78.74].every(x=>holes.some(([a,b,r])=>a===x && b===23.625 && r===12.795)) ||
        !names.every((_,i)=>footprint.pads!.some(p=>p.padNumber===String(i+1) &&
          (i>=5 || p.y===61.025 && Math.abs(p.x-(i-2)*25.59)<.01))))
      throw Error("Micro-USB 5P 的手册链接、焊尾或定位孔未核实。");
    requireNets(usb,{GND:5,[input]:1,...(s3?{USB_DP:1,USB_DN:1}:{})});
  } else {
    const usb=add("USB1","C165948",16,[175,740,0],name=>{
      if (/^(GND|SHIELD|SHELL|CASE|EH)\d*$/.test(name)) return ground;
      if (/^VBUS\d*$/.test(name)) return input;
      if (/^CC[12]$/.test(name)) return name;
      if (/^SBU[12]$/.test(name)) return "NC";
      if (/^(D[PN+-][12]?|D[12][+-])$/.test(name))
        return s3?(/[P+]/.test(name)?"USB_DP":"USB_DN"):"NC";
      throw Error("USB1 端子功能未核实："+name);
    });
    requireNets(usb,{GND:6,[input]:2,CC1:1,CC2:1,...(s3?{USB_DP:2,USB_DN:2}:{})});
    // 接口置于左板边，焊尾朝板内。以两只 CC 的实际位置判断封装朝向。
    const pads=usb.device.footprint.pads!;
    const cc=pads.filter(p=>/^CC/.test(usb.pins[p.padNumber]!));
    if (cc.length!==2 || Math.abs(cc[0]!.y-cc[1]!.y)>1 || !cc[0]!.y) throw Error("USB1 焊尾方向未核实。");
    usb.place[2]=cc[0]!.y<0?90:270;
  }
  function passive(id:string,code:string,a:string,b:string,x:number,y:number,value:string,angle=0) {
    // 无极性元件只分配两端，不赋予端子电气方向。
    const first=catalog.get(code)?.symbol.pins?.[0];
    const c=add(id,code,2,[x,y,angle],(_,p)=>p===first?a:b,value);
    requireNets(c,{[a]:1,[b]:1});
  }
  function diode(id:string,code:string,k:string,a:string,x:number,y:number) {
    const d=add(id,code,2,[x,y,0],(n,p)=>{
      // C2980403 的 CLI 符号仅标数字。getDocumentSource 中阴极折线接 1 脚，阳极接 2 脚。
      if (code==="C2980403" && p.pinNumber===n) return n==="1"?k:n==="2"?a:"NC";
      return /^(K|C|CATHODE|-)$/.test(n)?k:/^(A|ANODE|\+)$/.test(n)?a:"NC";
    });
    requireNets(d,{[k]:1,[a]:1});
  }
  if (mods.usbConnector!=="micro-usb") {
    passive("R_CC1","C23186","CC1",ground,450,475,"5.1k");
    passive("R_CC2","C23186","CC2",ground,450,990,"5.1k");
  }
  if (mods.tvs!==false) diode("D1","C2980403",input,ground,230,1140);
  if(mods.regulator==="AP63203") {
    if(!s3) throw Error("低热耗方案目前只适用于 ESP32-S3 标准板。");
    // Diodes DS41326 表 2，固定 3.3 V。FB 采样滤波后的输出，BST 电容接 SW。
    const names=["FB","EN","VIN","GND","SW","BST"],nets=[supply,input,input,ground,"BUCK_SW","BUCK_BST"];
    const reg=add("U_REG","C780769",6,[850,1350,0],(name,p)=>{
      const i=Number(p.pinNumber)-1;
      if(names[i]!==name) throw Error("AP63203 引脚定义变化，需重新核对。");
      return nets[i]!;
    });
    requireNets(reg,{[input]:2,GND:1,[supply]:1,BUCK_SW:1,BUCK_BST:1});
    passive("C_IN1","C440198",input,ground,970,1350,"10uF",90);
    passive("C_IN2","C14663",input,ground,1060,1350,"100nF",90);
    passive("C_BST","C14663","BUCK_BST","BUCK_SW",825,1465,"100nF");
    // SW 接面向自举电容的近端，缩小开关节点，避免绕到电感背面。
    passive("L1","C6808101","BUCK_SW",supply,850,1620,"3.9uH",270);
    for(const i of [1,2]) passive("C_OUT"+i,"C97972",supply,ground,1050,1450+i*155,"22uF");
    for(const [id,v] of [["C6808101","3.9uH"],["C97972","22uF"]] as const)
      if(catalog.get(id)?.attributes?.Value!==v) throw Error("降压器配套件标称值核验失败 "+id);
  } else {
    const reg=add("U_REG","C2891839",4,[850,1350,0],n=>
      /^(VIN|IN)$/.test(n)?input:/^(VOUT|OUT|TAB|VOUT\(TAB\))$/.test(n)?supply:n==="GND" || n==="ADJ(GND)"?ground:"NC");
    requireNets(reg,{[input]:1,GND:1,[supply]:2});
    for (const [side,net,x] of [["IN",input,530],["OUT",supply,1170]] as const) {
      passive("C_"+side+"1","C440198",net,ground,x,1450,"10uF");
      passive("C_"+side+"2","C14663",net,ground,x,1250,"100nF");
    }
  }
  if (mods.powerLed!==false) {
    passive("R_PWR","C21190",supply,"PWR_A",240,1510,"1k");
    diode("LED_PWR","C84256",ground,"PWR_A",240,1730);
  }
  if (pico) return shiftLayout();

  function button(id:string,net:string,x:number,y=300) {
    // TS-1187A 顶视图：长边水平时上下两行各为一组常通端子。
    const pads=catalog.get("C21262538")?.footprint.pads;
    if (!pads || pads.length!==4 || pads.some(p=>Math.abs(Math.abs(p.y)*.0508-3.7)>.15 || Math.abs(p.x)<100))
      throw Error("未核实 TS-1187A 的触点方向。");
    const row=new Map(pads.map(p=>[p.padNumber,p.y>0?net:ground]));
    const c=add(id,"C21262538",4,[x,y,0],(_,p)=>row.get(p.pinNumber) ?? "NC");
    requireNets(c,{[net]:2,GND:2});
  }
  function header(id:string,nets:string[],x:number,y:number) {
    const c=add(id,"C5116483",4,[x,y,0],(_,p)=>nets[Number(p.pinNumber)-1] ?? "NC");
    const pads=[...c.device.footprint.pads!].sort((a,b)=>Number(a.padNumber)-Number(b.padNumber));
    if (pads.some((p,i)=>!p.holeDiameter || p.padNumber!==String(i+1) ||
        Math.abs(p.x-pads[0]!.x)>0.1 && Math.abs(p.y-pads[0]!.y)>0.1 ||
        Math.abs(Math.hypot(p.x-pads[0]!.x,p.y-pads[0]!.y)-100*i)>.1))
      throw Error("排针孔径或 2.54 mm 脚距未核实。");
    c.place[2]=Math.abs(pads[0]!.x-pads[3]!.x)>1?90:0;
  }
  const reset=stm?"NRST":"EN";
  passive("R_"+reset,"C25804",supply,reset,1370,1100,"10k");
  passive("C_"+reset,"C14663",reset,ground,1550,1100,"100nF");
  button("SW_RST",reset,1240);
  if (stm) {
    passive("R_BOOT0","C25804","BOOT0",ground,2460,1410,"10k");
    passive("R_PC13","C21190",supply,"PC13_A",1700,1630,"1k");
    diode("LED_PC13","C84256","PC13","PC13_A",1940,1630);
    header("J_SWD",[supply,"SWDIO","SWCLK",ground],2830,1100);
    for (const [i,[x,y]] of ([[1760,1300],[1940,805],[2340,920],[2170,1390]] as const).entries())
      passive("C_MCU"+(i+1),"C14663",supply,ground,x,y,"100nF");
  } else {
    const y=u.place[1]+300;
    passive("C_MCU","C14663",supply,ground,1540,y,"100nF",90);
    passive("R_BOOT","C25804",supply,"IO0",2520,815,"10k");
    button("SW_BOOT","IO0",2490);
    // 复用已核对的按键几何及上拉电阻。IO4/5 也连到 J_IO，必须作为输入使用。
    for(let i=1;i<=buttons;i++) {
      const x=i===1?1840:360;
      const net=gpio[i-1]!;
      button("SW_USER"+i,net,x,i===1?300:200);
      passive("R_USER"+i,"C25804",supply,net,x,i===1?520:360,"10k");
    }
    header("J_IO",gpio,1430,780);
    header("J_PWR",[input,supply,ground,ground],840,430);
    header("J_UART",[supply,"RXD0","TXD0",ground],2830,1320);
  }
  return shiftLayout();

  function shiftLayout() {
    for (const c of parts) c.place[1]+=offsetY;
    return parts;
  }
}
