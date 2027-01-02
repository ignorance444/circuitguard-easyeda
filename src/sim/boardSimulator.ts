import { execFile } from "node:child_process";
import { lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import type { Progress } from "../progress.ts";
import { inspectProject, type BoardSnapshot } from "../semantic/inspectBoard.ts";
import {inspectSensors} from "../toolkit/sensor.ts";
import { runPreflight } from "./electricalPreflight.ts";

type Status = "pass" | "warning" | "fail";
type Check = {
  id:"power"|"cc"|"ldo"|"led"|"rc"|"boot"|"sensor"|"i2c"|"spi"|"thermal"; title:string; status:Status|"skip";
  detail:string; assumptions:string; suggestion:string;
  values?:Record<string,number>;
};
type Waveform =
  | {kind:"rc"; title:string; tauMs:number; riseMs:number; vdd:number; points:{tMs:number;v:number}[]}
  | {kind:"ldo"; title:string; thetaJA:number; points:{currentMa:number;powerW:number;tjC:number}[]};
export interface SimulationResult {
  engine:"ngspice"|"builtin-nodal";
  engineLabel:string;
  status:Status;
  summary:string;
  checks:Check[];
  waveforms:Waveform[];
  netlist:string;
}

export function parsePassiveValue(raw:unknown, kind:"R"|"C") {
  if (typeof raw!=="number" && typeof raw!=="string") return;
  const s=String(raw).trim().replace(/\s+/g,"").replace(/[μµ]/g,"u");
  const m=s.match(kind==="R" ? /^(\d+(?:\.\d+)?)([kKMGm]?)(?:[rRΩΩ]|ohms?)?$/ :
    /^(\d+(?:\.\d+)?)([pnum]?)[fF]?$/);
  if (!m) return;
  const scale:Record<string,number>={"":1,k:1e3,K:1e3,M:1e6,G:1e9,m:1e-3,u:1e-6,n:1e-9,p:1e-12};
  const value=Number(m[1])*scale[m[2]!]!;
  if (Number.isFinite(value) && value<=1e15 && (value>=1e-15 || kind==="R" && value===0)) return Number(value.toPrecision(12));
}

type DesignPart={id:string;value?:string;symbol?:{pins?:Array<string|{num:string;name:string}>}};
// 仅用同工程的设计文件补充阻容值、符号脚名，连接始终来自 PCB 实例。
async function readDesign(dir:string, name:string) {
  const parts=new Map<string,DesignPart>();
  if (/\.eprj3$/i.test(dir)) dir=dirname(dir);
  if (basename(dir).toLowerCase()!=="project") return parts;
  try {
    const file=join(dirname(dir),"design.json");
    const stat=await lstat(file);
    if (!stat.isFile() || stat.nlink!==1 || stat.size>8*1024*1024) return parts;
    const d=JSON.parse(await readFile(file,"utf8"));
    if (d?.name===name && Array.isArray(d.parts)) {
      for (const p of d.parts) if (typeof p?.id==="string") parts.set(p.id,p);
    }
  } catch { /* 普通导入工程可没有 design.json */ }
  return parts;
}

const ground=(n:string)=>/^(?:GND|0|VSS)$/i.test(n);
const nominal=(n:string)=>/^(?:\+?5V|VBUS|V5|VCC_5V)$/i.test(n) ? 5 : /^\+?(?:3V3|3\.3V|V3V3|VCC_3V3)$/i.test(n) ? 3.3 : 0;
const fmt=(v:number)=>Number(v.toFixed(4));
const ohms=(v:number|undefined)=>v===undefined?"阻值未知":v>=1000?v/1000+" kΩ":v+" Ω";
function extract(board:BoardSnapshot, design:Map<string,DesignPart>) {
  const pins=new Map<string,Map<string,string>>();
  for (const pad of board.pads) if (pad.componentId && pad.net) {
    if (!pins.has(pad.componentId)) pins.set(pad.componentId,new Map());
    pins.get(pad.componentId)!.set(pad.padNumber,pad.net);
  }
  return board.components.map(c=>{
    const ref=c.designator || c.id, part=design.get(ref), props=c.properties;
    const map=pins.get(c.id) ?? new Map<string,string>();
    const labels=new Map<string,string>();
    if (Array.isArray(part?.symbol?.pins)) for (const p of part.symbol.pins) {
      const [num,label]=typeof p==="string"?p.split(":"):[p?.num,p?.name];
      if (num && typeof label==="string") labels.set(label.toUpperCase(),map.get(String(num)) ?? "");
    }
    const name=[c.deviceName,props.key.manufacturerId,c.footprintName,typeof part?.value==="string"?part.value:""].join(" ");
    const kind=/^R(?:\d|_)/i.test(ref)?"R":/^C(?:\d|_)/i.test(ref)?"C":undefined;
    const value=kind && [props.key.value,part?.value,props.basic.name,c.deviceName]
      .map(v=>parsePassiveValue(v,kind)).find(v=>v!==undefined);
    const nets=[...map.values()];
    return {ref,name,kind,value,nets,map,labels,description:props.more.description ?? "",
      other:(n:string)=>nets.length===2 && nets.includes(n) ? nets.find(x=>x!==n) ?? "" : ""};
  });
}
type Part=ReturnType<typeof extract>[number];

function spiceDeck(parts:Part[],rails:string[],voltage:(n:string)=>number,diodes:Map<Part,{a:string;k:string;vf?:number}>,stopMs:number) {
  // 所有外部名称转为唯一的 ASCII 标识符，绝不拼入原始文本或控制语句。
  const safe=(s:string)=>s.replace(/[^a-zA-Z0-9_]/g,"_").slice(0,40);
  const nodes=new Map<string,string>();
  function node(n:string) {
    if (ground(n)) return "0";
    if (!nodes.has(n)) nodes.set(n,"N"+nodes.size+"_"+safe(n));
    return nodes.get(n)!;
  }
  const lines=["* CircuitGuard - equivalent passive network, ideal supply steps",
    "* MCU, regulator dynamics, TVS breakdown and PCB parasitics omitted"];
  rails.forEach((n,i)=>lines.push("V"+i+" "+node(n)+" 0 DC "+voltage(n)+" PULSE(0 "+voltage(n)+" 1n 1n 1n 1 2)"));
  parts.forEach((p,i)=>{
    const [a,b]=p.nets;
    if (!a || !b || a===b || p.nets.length!==2) return;
    const id=i+"_"+safe(p.ref);
    if (p.kind && p.value!==undefined)
      lines.push(p.kind+id+" "+node(a)+" "+node(b)+" "+(p.value || "1e-6"));
    const d=diodes.get(p);
    if (d) lines.push("D"+id+" "+node(d.a)+" "+node(d.k)+" "+(d.vf?"LED"+d.vf:"DGEN"));
  });
  // LED 指数近似在 25 °C、1 mA 处取给定 Vf，浮置控制端以 1 TΩ 泄漏提供直流参考。
  lines.push(".temp 25",".model DGEN D");
  for (const vf of [2,3]) lines.push(".model LED"+vf+" D(Is="+(0.001/Math.expm1(vf/(2*.02569)))+" N=2 Tnom=25)");
  for (const [n,id] of nodes) if (!voltage(n)) lines.push("Rleak"+id+" "+id+" 0 1e12");
  lines.push(".op",".tran "+Number((stopMs/200000).toPrecision(10))+" "+Number((stopMs/1000).toPrecision(10)),".end","");
  return lines.join("\n");
}

export function simulateSnapshot(board:BoardSnapshot,design=new Map<string,DesignPart>()):SimulationResult {
  const parts=extract(board,design), nets=board.graph.nets;
  const feeds=new Map<string,number>();
  for (const p of parts) {
    const rating=p.name.match(/POWER[_ -](5V|3V3|3\.3V)\b/i)?.[1];
    if (rating) for (const n of p.nets) if (/^(VCC|VDD)$/i.test(n)) feeds.set(n,nominal(rating));
  }
  const voltage=(n:string)=>feeds.get(n) ?? nominal(n);
  const rails=Object.keys(nets).filter(voltage), grounds=Object.keys(nets).filter(ground);
  const resistors=parts.filter(p=>p.kind==="R"), caps=parts.filter(p=>p.kind==="C");
  const usb=parts.find(p=>p.labels.has("CC1") || !/MICRO/i.test(p.name) && /TYPE[-_ ]?C|USB[-_ ]?C\b/i.test(p.name));
  const reg=parts.find(p=>/AMS1117[-_]3\.3|ME6211C33|AP63203/i.test(p.name));
  const mcu=parts.find(p=>/ESP32|STM32|RP2040/i.test(p.name) && /^(U|IC)\d/i.test(p.ref));
  const pico=!!mcu && /RP2040/i.test(mcu.name);
  const missingSupply=mcu && (!mcu.nets.some(ground) || !mcu.nets.some(voltage));
  const timer=parts.find(p=>/\b(?:NE|LM|TLC)?555/i.test(p.name) && /^(U|IC)/i.test(p.ref));
  const checks:Check[]=[], waveforms:Waveform[]=[];
  function add(id:Check["id"],title:string,status:Check["status"],detail:string,assumptions="",suggestion="",values?:Check["values"]) {
    checks.push({id,title,status,detail,assumptions,values,suggestion:status==="warning" || status==="fail"?suggestion:""});
  }

  const powerIssues:string[]=[], shorts:string[]=[];
  const endpoints=(n:string)=>new Set(nets[n]?.map(e=>e.componentId).filter(Boolean)).size;
  for (const n of [...rails,...grounds]) if (endpoints(n)<2) powerIssues.push(n+" 单端或开路");
  if (!grounds.length) powerIssues.push("缺少 GND");
  if (!rails.length) powerIssues.push("未识别额定电压");
  const inlet=usb ?? parts.find(p=>/MICRO/i.test(p.name) && /USB/i.test(p.ref+" "+p.name));
  if (reg || inlet) {
    if (!rails.some(n=>voltage(n)===5)) powerIssues.push("未找到 5 V 输入");
    if (reg && !rails.some(n=>voltage(n)===3.3)) powerIssues.push("未找到 3.3 V 输出");
  }
  for (const p of parts) {
    for (const [pin,n] of p.labels) {
      if (/^(VIN|VOUT|VBUS|VCC|3V3|VDD\w*)$/.test(pin) && ground(n) ||
          /^(GND|VSS\w*)$/.test(pin) && voltage(n)) shorts.push(p.ref+"."+pin+" 接 "+n);
    }
  }
  for (const n of Object.keys(nets)) if (/(?:5V|3V3|VCC|VDD).*GND|GND.*(?:5V|3V3|VCC|VDD)/i.test(n)) shorts.push(n);
  const seen=new Map<string,string>();
  for (const p of board.pads) if (p.net && (ground(p.net)||voltage(p.net))) {
    const id=JSON.stringify([p.componentId,p.padElementId]), prior=seen.get(id);
    if (prior && voltage(prior)!==voltage(p.net)) shorts.push(prior+" 与 "+p.net+" 共焊盘");
    seen.set(id,p.net);
  }
  for (const r of resistors) if (r.value!==undefined && r.value<=1 && r.nets.some(voltage) && r.nets.some(ground))
    shorts.push(r.ref+" "+ohms(r.value)+" 跨接电源与地");
  for (const p of [inlet,reg,mcu]) if (p && (!p.nets.some(ground) || !p.nets.some(voltage))) powerIssues.push(p.ref+" 供电或接地断开");
  for (const n of rails) {
    const attached=parts.filter(p=>p.nets.includes(n));
    if (attached.length && attached.every(p=>p.kind==="C" || p.kind==="R" && (p.value ?? Infinity)>=1e5))
      powerIssues.push(n+" 仅接高阻或电容，未确认供电路径");
  }
  if(mcu && !mcu.nets.length) powerIssues.push(mcu.ref+" 主控所有引脚均未连接，整板不能启动");
  add("power","电源轨与短路",shorts.length || missingSupply?"fail":powerIssues.length?"warning":"pass",
    [...rails,...grounds].map(n=>n+" · "+endpoints(n)+" 器件").concat(shorts.map(s=>"疑似短路 "+s),powerIssues).join("，"),
    "按标称轨和焊盘网表检查，对地 ≤ 1 Ω 提示短路，≥ 100 kΩ 视作高阻，铜箔断连另查 DRC。","核查供电入口、回流与低阻跨接。");

  const ccOhms:Record<string,number>={};
  const cc=["CC1","CC2"].map(n=>{
    const links=resistors.filter(r=>r.nets.includes(n));
    const r=links[0], value=r?.value;
    if (links.length===1 && value!==undefined) ccOhms[n+"Ohms"]=value;
    const ok=usb?.nets.includes(n) && (usb.labels.get(n) ?? n)===n && links.length===1 && r && ground(r.other(n)) &&
      value!==undefined && value>=4590 && value<=5610;
    return {ok,text:n+" · "+(r?r.ref+" "+ohms(value):"缺下拉")+(ok?" → GND":"，接线或阻值异常")};
  });
  const typeC=usb || parts.some(p=>/^R_CC[12]$/i.test(p.ref));
  add("cc","Type-C CC 下拉",!typeC?"skip":cc.every(c=>c.ok)?"pass":"warning",
    typeC?cc.map(c=>c.text).join("，"):parts.some(p=>/micro/i.test(p.name))?"Micro-USB 5P 无 CC":"未识别 Type-C",
    "独立下拉范围 4.59–5.61 kΩ。","检查接口两脚各自到地的 5.1 kΩ 电阻。",ccOhms);

  const model=reg?.name.match(/AMS1117[-_]3\.3|ME6211C33[\w-]*/i)?.[0];
  const ams=/AMS/i.test(model ?? "");
  const input=reg?.labels.get("VIN") ?? (ams?reg?.map.get("3"):reg?.nets.find(n=>voltage(n)===5));
  const output=reg?.labels.get("VOUT") ?? (ams?reg?.map.get("2"):reg?.nets.find(n=>voltage(n)===3.3));
  const vin=voltage(input ?? ""),vout=voltage(output ?? "");
  if (reg && /AP63203/i.test(reg.name)) {
    const issues:string[]=[];
    ["+3V3","+5V","+5V","GND","BUCK_SW","BUCK_BST"].forEach((net,i)=>{
      if (reg.map.get(String(i+1))!==net) issues.push(reg.ref+"."+ (i+1)+" 应接 "+net);
    });
    function check(ref:string,a:string,b:string,cap?:number) {
      const part=parts.find(p=>p.ref===ref);
      if(!part || part.other(a)!==b || (cap!==undefined ?
        part.value===undefined || Math.abs(part.value/cap-1)>1e-5 : !/3\.9\s*[uµμ]H/i.test(part.name)))
        issues.push(ref+" 参数或连接不符");
    }
    check("L1","BUCK_SW","+3V3");
    check("C_BST","BUCK_BST","BUCK_SW",100e-9);
    check("C_IN1","+5V","GND",10e-6);
    check("C_IN2","+5V","GND",100e-9);
    for(const ref of ["C_OUT1","C_OUT2"]) check(ref,"+3V3","GND",22e-6);
    const efficiency=0.85,pout=3.3*0.8;
    add("ldo","开关降压与损耗估算",issues.length?"fail":"pass","AP63203 · "+(issues.length?issues.join("，"):
      "5 → 3.3 V，800 mA 时估算变换损耗 "+(pout*(1/efficiency-1)).toFixed(2)+" W，输入约 "+Math.round(pout/efficiency/5*1000)+" mA。"),
      "按效率 85% 估算整个变换电路。请核对电源供电能力、地铜和散热过孔，实测纹波、效率和温升。",
      "复核降压器引脚、反馈回路、电感及电容。");
    const planes=[1,2].every(layer=>board.pours.some(p=>p.netName==="GND" && p.layerId===layer));
    const nearby=new Set<string>(),missing:string[]=[];
    for(const ref of [reg.ref,"C_IN1","C_OUT1","C_OUT2"]) {
      const c=board.components.find(t=>t.designator===ref);
      const pad=c && board.pads.find(p=>p.componentId===c.id && p.net==="GND");
      const vias=board.vias.filter(v=>v.net==="GND" && pad && "x" in pad && Math.hypot(v.x!-pad.x,v.y!-pad.y)<=110);
      vias.forEach(v=>nearby.add(v.id));
      if(!vias.length)missing.push(ref);
    }
    const sw=board.traces.filter(t=>t.netName==="BUCK_SW");
    const length=sw.reduce((s,t)=>s+Math.hypot(t.startX!-t.endX!,t.startY!-t.endY!),0)*.0254;
    const loop=length>0 && length<5 && sw.every(t=>t.layerId===1) && !board.vias.some(v=>v.net==="BUCK_SW");
    add("thermal","电源散热布局",planes && !missing.length && nearby.size>=4 && loop?"pass":"warning",
      (planes?"双面 GND 覆铜边界":"缺少双面 GND 覆铜边界")+"，电源区 "+nearby.size+" 个地过孔，SW 总线长 "+length.toFixed(2)+" mm。"+
        (missing.length?missing.join("、")+" 附近未找到地过孔。":""),
      "布局初筛按接地焊盘周围 110 mil、SW 顶层小于 5 mm 检查。覆铜连续性、铜厚与温升仍需复核。",
      "核对电源区散热过孔、开关节点长度和底层回流。");
  } else if (reg && vin>vout && vout===3.3 && reg.nets.some(ground)) {
    const thetaJA=60;
    const points=[100,300,500,800].map(currentMa=>{
      const powerW=fmt((vin-vout)*currentMa/1000);
      return {currentMa,powerW,tjC:fmt(25+powerW*thetaJA)};
    });
    waveforms.push({kind:"ldo",title:model+" 负载温升",thetaJA,points});
    const hot=points.filter(p=>p.powerW>1 || p.tjC>100);
    add("ldo","LDO 稳压与热耗",hot.length?"warning":"pass",model+" · "+vin+" → "+vout+" V，"+
      points.map(p=>p.currentMa+" mA / "+p.powerW+" W / "+p.tjC+" °C").join("，"),
      "假设环境 25 °C，θJA = 60 °C/W，忽略静态电流。扫描点不代表允许负载。",
      hot.map(p=>p.currentMa).join("、")+" mA 热耗偏高，核对限流、压差和散热铜面积，考虑降载或降压转换器。");
  } else add("ldo","LDO 稳压与热耗",reg?"warning":"skip",reg?"供电路径未核验":"未识别适用稳压器","","复核 VIN、VOUT 与 GND。");

  const diodes=new Map<Part,{a:string;k:string;vf?:number}>();
  const ledDetails:string[]=[], currents:Record<string,number>={};
  let over=false, uncertain=false;
  for (const p of parts) {
    const led=/^LED/i.test(p.ref) || /^D/i.test(p.ref) && /LED/i.test(p.name);
    if (!led && !/^D[\d_]/i.test(p.ref)) continue;
    const anode=p.labels.get("A") || p.labels.get("+");
    const cathode=p.labels.get("K") || p.labels.get("-") || p.labels.get("C");
    if (!led) {
      if (anode && cathode) diodes.set(p,{a:anode,k:cathode});
      else if (/SMF5\.0A/i.test(p.name) && p.nets.some(ground) && p.nets.some(voltage))
        diodes.set(p,{a:p.nets.find(ground)!,k:p.nets.find(voltage)!});
      continue;
    }
    const color=p.description+" "+p.name;
    const rated=Number(p.description.match(/正向压降\(Vf\):([\d.]+)V/i)?.[1]);
    const vf=rated>0 && rated<6?rated:/蓝|绿|白|BLUE|GREEN|WHITE/i.test(color)?3:2;
    const unknown=!/红|黄|蓝|绿|白|RED|YELLOW|BLUE|GREEN|WHITE|-RD/i.test(color);
    const low=(n:string)=>ground(n) || /^(?:PC13|GPIO\d+|IO\d+)$/i.test(n);
    const supply=(n:string)=>voltage(n) || (n==="OUT" && timer ? voltage(timer.map.get("8") ?? "") : 0);
    const a=anode || p.nets.find(n=>!low(n) && (supply(n) || resistors.some(r=>supply(r.other(n))))) || "";
    const k=cathode || p.other(a);
    if (a && k) diodes.set(p,{a,k,vf});
    const links=resistors.filter(r=>low(k) && supply(r.other(a)) || supply(a) && low(r.other(k)));
    const r=links[0];
    if (!a || !k || links.length!==1 || !r?.value) {
      ledDetails.push(p.ref+" 未确认有效串联限流");
      if (supply(a) && low(k) || r?.value===0) over=true;
      uncertain=true;
      continue;
    }
    const rail=supply(a) || supply(r.other(a)), current=1000*Math.max(0,rail-vf)/r.value;
    currents[p.ref+"Ma"]=current;
    over ||= current>20;
    uncertain ||= current<.5 || unknown;
    ledDetails.push(p.ref+" + "+r.ref+" "+ohms(r.value)+" · Vf "+vf+" V"+(unknown?"（颜色待核）":"")+
      " · "+fmt(current)+" mA"+(current>20?" 过流":current<.5?" 偏暗":"")+
      (!ground(k) && low(k)?"（"+k+" 拉低时）":""));
  }
  add("led","LED 直流电流",over?"fail":uncertain?"warning":ledDetails.length?"pass":"skip",
    ledDetails.join("，") || "未识别 LED","优先用库中 Vf，缺失时红黄按 2.0 V、蓝绿白按 3.0 V、未知按 2.0 V。GPIO 按理想电平。Vf 随电流变化，亮度需实测。",
    over?"过流风险，增大串联电阻并核对驱动能力。":"核对颜色、极性、亮度和限流阻值。",currents);

  const expected=/STM32/i.test(mcu?.name ?? "")?["NRST","BOOT0"]:mcu && !pico?["EN","IO0"]:[];
  const boot:string[]=[], rc:string[]=[], levels:Record<string,number>={};
  let badBoot=false, badRc=false, stopMs=0;
  for (const n of ["EN","NRST","BOOT0","IO0"]) {
    if (!expected.includes(n) && !Object.hasOwn(nets,n)) continue;
    const connected=!expected.includes(n) || mcu!.nets.includes(n);
    const pulls=resistors.filter(r=>r.nets.includes(n));
    // 节点 KCL：V = Σ(Vi/Ri) / Σ(1/Ri)。每条支路都必须有可识别的直流边界。
    let conductance=0, current=0, vdd=0;
    let valid=connected && pulls.length>0;
    for (const r of pulls) {
      const end=r.other(n), v=voltage(end);
      if (!r.value || (!v && !ground(end))) { valid=false; continue; }
      conductance+=1/r.value;
      current+=v/r.value;
      vdd=Math.max(vdd,v);
    }
    const dc=current/conductance, low=n==="BOOT0";
    if (valid) levels[n+"V"]=dc;
    const ok=valid && (low ? dc<=.3*(vdd || 3.3) : vdd>0 && dc>=.7*vdd);
    badBoot ||= !ok;
    boot.push(n+" "+(valid?fmt(dc)+" V":"悬空或未核验")+(ok?low?" 下拉":" 上拉":"，应"+(low?"拉低":"拉高")));
    if (n==="EN" || n==="NRST") {
      const cs=caps.filter(c=>c.nets.includes(n));
      if (!valid || !vdd || pulls.some(r=>!voltage(r.other(n))) || !cs.length || cs.some(c=>!c.value || !ground(c.other(n)))) {
        badRc=true;
        rc.push(n+" 未确认上拉及对地电容");
        continue;
      }
      const capacitance=cs.reduce((sum,c)=>sum+c.value!,0);
      const tauMs=1000*capacitance/conductance, riseMs=-tauMs*Math.log(.3);
      const points=Array.from({length:40},(_,i)=>{
        const tMs=5*tauMs*i/39;
        return {tMs,v:dc*(1-Math.exp(-tMs/tauMs))};
      });
      stopMs=Math.max(stopMs,5*tauMs);
      waveforms.push({kind:"rc",title:n+" 上电复位",vdd:dc,tauMs,riseMs,points});
      rc.push(n+" · "+ohms(fmt(1/conductance))+" × "+fmt(capacitance*1e9)+" nF · τ "+fmt(tauMs)+
        " ms · "+fmt(.7*dc)+" V 阈值 "+fmt(riseMs)+" ms");
    }
  }
  add("rc","RC 上电阶跃",badRc?"warning":rc.length?"pass":"skip",rc.join("，") || "未识别 EN / NRST",
    "理想阶跃、初始 0 V，高阈值 0.7 × Vdd。","检查复位脚上拉、电容和地网。");
  if (timer) {
    const dis=timer.map.get("7") ?? "", timing=timer.map.get("6") ?? "", supply=timer.map.get("8");
    const ra=resistors.find(r=>r.other(dis)===supply)?.value;
    const rb=resistors.find(r=>r.other(dis)===timing)?.value;
    const c=caps.find(p=>ground(p.other(timing)))?.value;
    if (dis && timing && timing===timer.map.get("2") && supply && ra && rb && c) {
      levels.frequencyHz=1.44/((ra+2*rb)*c);
      levels.dutyPercent=100*(ra+rb)/(ra+2*rb);
      boot.push("555 无稳态 "+fmt(levels.frequencyHz)+" Hz，占空比 "+fmt(levels.dutyPercent)+"%");
    } else {badBoot=true;boot.push("555 未确认无稳态定时网络");}
  }
  if(pico) boot.push(missingSupply?"RP2040 主控未供电，不能启动":"RP2040 多电源域、Flash、时钟与启动条件待核验");
  add("boot","启动脚直流电平",missingSupply?"fail":badBoot||pico?"warning":boot.length?"pass":"skip",boot.join("，") || "未识别启动脚",
    "按键释放，忽略内部拉阻和漏电。"+(timer?"555 按标准无稳态拓扑估算。":""),"核对外部上拉、下拉和启动时序。",levels);

  const sensors=inspectSensors(board);
  if(sensors.length)add("sensor","温湿度传感器接线与去耦",sensors.some(s=>s.issues.length)?"fail":"pass",
    sensors.flatMap(s=>[s.detail,...s.issues]).join("。"),
    "根据 PCB 焊盘、地址和料号核对，距离取电源焊盘中心直线距离。未验证实际应答、精度或热偏差。",
    "核对传感器供电、悬空脚、上拉和去耦电容。");
  const memories=parts.filter(p=>/24LC256/i.test(p.name));
  const spi=parts.find(p=>/25LC256/i.test(p.name));
  if(spi) {
    const pins=["SPI_CS","SPI_MISO","+3V3","GND","SPI_MOSI","SPI_SCK","+3V3","+3V3"];
    const ok=pins.every((n,i)=>spi.map.get(String(i+1))===n) &&
      resistors.some(r=>r.other("SPI_CS")==="+3V3" && r.value===4700);
    add("spi","SPI 存储器接线",ok?"pass":"warning",spi.ref+(ok?" 片选有 4.7 kΩ 上拉，WP 和 HOLD 接高电平。":" 未确认标准底板引脚及片选上拉。"),
      "仅按 25LC256 直插底板核对接线，不覆盖时序和固件。","核对片选、保护、保持和收发方向。");
  }
  if(memories.length || spi && nets.SDA && nets.SCL) {
    const issues:string[]=[],descriptions:string[]=[],used=new Set<number>();
    for(const chip of memories) {
      const addrPins=["1","2","3"].map(n=>chip.map.get(n));
      if(addrPins.some(n=>n!=="+3V3" && n!=="GND")) issues.push(chip.ref+" 地址脚电平未确认");
      else {
        const addr=addrPins.reduce<number>((a,n,i)=>a+(n==="+3V3"?1<<i:0),0x50);
        const hex="0x"+addr.toString(16);
        if(chip.map.get("5")==="SDA" && chip.map.get("6")==="SCL") {
          if(used.has(addr)) issues.push(hex+" 地址冲突");
          used.add(addr);
        }
        descriptions.push(chip.ref+" "+hex);
      }
      if(!["GND","SDA","SCL","GND","+3V3"].every((n,i)=>chip.map.get(String(i+4))===n))
        issues.push(chip.ref+" 供电、总线或写使能与实验板规格不符");
    }
    for(const n of ["SDA","SCL"]) {
      const pullups=resistors.filter(r=>r.other(n)==="+3V3");
      if(!pullups.length || pullups.some(r=>!r.value)) {issues.push(n+" 上拉未核实");continue;}
      const eq=1/pullups.reduce((s,r)=>s+1/r.value!,0), rise=.8473*eq*.1;
      descriptions.push(n+" "+ohms(eq)+"，约 "+Math.round(rise)+" ns");
      if(rise>1000 || (3.3-.4)/eq>.003) issues.push(n+" 需复核上升时间或灌电流");
    }
    add("i2c","I²C 地址与上拉",issues.length?(issues.some(i=>i.includes("地址冲突"))?"fail":"warning"):"pass",
      [...descriptions,...issues].join("。"),"按 3.3 V 实验板、每线 100 pF、100 kHz 估算，未计外接上拉。400 kHz 需另核 300 ns 上限。",
      "核对 A0–A2、写保护、电源、上拉与外部控制器。");
  }
  const count=(s:Check["status"])=>checks.filter(c=>c.status===s).length;
  const status=count("fail")?"fail":count("warning")?"warning":"pass";
  const summary=["通过 "+count("pass")+"/"+checks.length,count("fail") && count("fail")+" 项风险",
    count("warning") && (count("warning")===1 && checks.find(c=>c.status==="warning")?.id==="ldo"?"1 项热耗提醒":count("warning")+" 项提醒"),
    count("skip") && count("skip")+" 项不适用"].filter(Boolean).join("，");
  return {engine:"builtin-nodal",engineLabel:"内置等效仿真（非 SPICE 全模型）",status,summary,checks,waveforms,
    netlist:spiceDeck(parts,rails,voltage,diodes,stopMs || 5)};
}

async function runBatch(netlist:string) {
  const cwd=await mkdtemp(join(tmpdir(),"cg-spice-"));
  try {
    await writeFile(join(cwd,"board.cir"),netlist,{flag:"wx"});
    const {stdout,stderr}=await promisify(execFile)("ngspice",["-b","-n","-r","board.raw","board.cir"],
      {cwd,windowsHide:true,timeout:12000,maxBuffer:1024*1024});
    if (/error|aborted|singular matrix/i.test(stdout+stderr)) return false;
    const path=join(cwd,"board.raw");
    if ((await lstat(path)).size>64*1024*1024) return false;
    const raw=await readFile(path);
    return raw.includes("Plotname: Operating Point") && raw.includes("Plotname: Transient Analysis");
  } finally { await rm(cwd,{recursive:true,force:true}); }
}

export async function runBoardSimulation(projectDir:string,pcbUuid?:string,progress?:Progress) {
  const board=await inspectProject(projectDir,pcbUuid);
  if (!board.pcbCount) throw Error("原理图或工程摘要没有 PCB 焊盘网表，无法执行电气预检。");
  const {findings,simulator}=await runPreflight(board,progress);
  const result=simulateSnapshot(board,await readDesign(projectDir,board.name));
  if (simulator.available) {
    if (await runBatch(result.netlist).catch(()=>false)) {
      result.engine="ngspice";
      result.engineLabel="ngspice 批处理已完成 · 图表为内置等效计算";
    } else result.engineLabel+=" · ngspice 批处理未完成";
  }
  return {...result,findings,simulator:{...simulator,hint:result.engineLabel}};
}
