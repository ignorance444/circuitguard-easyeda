import type {BoardSnapshot} from "../semantic/inspectBoard.ts";
import {inspectSensors} from "../toolkit/sensor.ts";
import {parsePassiveValue} from "../sim/boardSimulator.ts";

export function factQuestion(text:string):"sensor"|"size"|"group"|"address"|"copper"|"pin"|"pull"|undefined {
  const q=text.normalize("NFKC").replace(/\s+/g,"").toLowerCase();
  if(q.length>90 || /如果|假如|外接|控制器|假设换|模拟|改成|新增|删|加一|为什么|如何设计|分析|建议|优缺点|原理|对比|上次|之前|换成|推荐/.test(q)) return;
  const parts=q.replace(/(?:请)?(?:简短|简洁|简单)回答[。!]*/,"").split(/[?。!,]+/).filter(Boolean);
  if(parts.length>1 && parts.length<=3 && parts.every(s=>factQuestion(s)))return "group";
  if(/^(?:请问|那)?(?:当前|板上|这块板的|刚加的|这颗)?(?:温湿度)?传感器(?:的)?(?:怎么接|怎么接线|接线|引脚|型号|地址|七位地址|怎么连|选了什么型号|用的什么型号)(?:是多少|是什么|是啥|分别是多少|的)?[?。!]*$/.test(q))return "sensor";
  if(/^(?:请问|帮我看看|看下|那)?(?:这个|这块|当前|现在的|现在这块)?(?:板子?|电路板|pcb|板框|工程)?(?:的)?(?:实际)?(?:板框)?(?:尺寸(?:是多少|多大)?|多大|几层|有几层|多大几层|有多少个?元器件|多少个?器件)[?。!]*$/.test(q))return "size";
  if(/^(?:当前|现在|这个|这块)?(?:板子?|pcb)?(?:的)?(?:有|有没有|铺了|铺好|已经铺了|铺|是否有)?(?:双面|两层)?(?:地铜|铺铜|覆铜|gnd覆铜)(?:情况|了吗|吗|有吗|铺好了吗|好了没)?[?。!]*$/.test(q))return "copper";
  if(/^(?:请问|那)?(?:当前|这块板的|板上|这|两个|两颗|这两颗|板上两颗|两片)?(?:i2c|eeprom|24lc256|芯片|存储器|u1和u2|它们)*(?:的)?(?:七位|7位)?地址(?:会冲突吗|是多少|分别是多少|有冲突吗|冲突吗|怎么确定|怎么分配的|是啥|是什么)?[?。!]*$/.test(q))return "address";
  if(/^(?:请问|那)?(?:j\d+|r\d+|u\d+|led\d+|c\d+)(?:的)?(?:引脚|针脚|接线|脚位|阻值|容值|是什么|怎么接|接哪里|连到哪里|连了哪些网络|的型号|型号)(?:是多少|是什么|分别是什么|怎么接)?[?。!]*$/.test(q))return "pin";
  if(/上拉/.test(q) && /sda|scl|总线|信号线|i2c|那两根|这块板/.test(q) &&
    !/并联|外部|主控|拔|模块|多个|第二组|拆|移除|改|降低|换|电源|供电|成本|封装|地址|布局|电流/.test(q) &&
    !/(?:\d+(?:\.\d+)?)(?:kω|欧|伏|v|mhz|nf)/.test(q))return "pull";
}

// 每次从当前 PCB 焊盘重新计算。无法直接证明时交给普通问答，不复用其他板或上轮的数值。
export function boardFacts(text:string,b:BoardSnapshot):string|undefined {
  const kind=factQuestion(text);
  if(!kind || !b.stackup.some(l=>l.kind==="copper"))return;
  if(kind==="group") {
    const answers=text.normalize("NFKC").replace(/(?:请)?(?:简短|简洁|简单)回答[。!]*/,"").split(/[?。!,]+/).filter(s=>s.trim())
      .map(s=>boardFacts(s,b));
    if(answers.every(Boolean))return answers.join("\n\n");
    return;
  }
  if(kind==="size" && b.estimatedBoardMm) {
    const {width,height}=b.estimatedBoardMm;
    return "当前板框约 **"+width+" × "+height+" mm**，"+b.stackup.filter(l=>l.kind==="copper").length+" 层铜，"+b.components.length+" 个器件。";
  }
  if(kind==="copper") {
    const planes=b.pours.filter(p=>p.netName==="GND");
    return planes.length?"GND 覆铜边界位于 "+planes.map(p=>p.layerId===1?"顶层":p.layerId===2?"底层":"层 "+p.layerId).join("、")+
      "。地网过孔 "+b.vias.filter(v=>v.net==="GND").length+" 个。填铜结果以客户端重建和 DRC 为准。":"当前 PCB 未识别到 GND 覆铜边界。";
  }
  const pins=(id:string)=>b.pads.filter(p=>p.componentId===id);
  const safe=(v:string|undefined|null)=>v?.replace(/[^\w+./#Ωµμ\-一-龥]/g,"").slice(0,60);
  if(kind==="sensor") {
    const devices=inspectSensors(b);
    if(!devices.length)return "当前 PCB 没有识别到 AHT20 或 HDC1080。";
    return devices.map(s=>s.detail+"。\n\n"+s.pins.join("，")+"。"+s.issues.join("。")).join("\n\n")+
      "\n\n地址为七位地址，实际应答需上电扫描。";
  }
  if(kind==="pin") {
    const ref=text.match(/(?:led|[jruc])\s*\d+/i)?.[0].replace(/\s/g,"").toUpperCase();
    const c=b.components.find(c=>c.designator===ref);
    if(!c || !ref)return;
    const list=pins(c.id);
    if(!list.length || list.length>16)return;
    return "**"+ref+"** · "+[safe(c.properties.key.manufacturerId),safe(c.properties.key.value)].filter(Boolean).join(" · ")+
      "\n\n"+list.sort((a,b)=>Number(a.padNumber)-Number(b.padNumber)).map(p=>safe(p.padNumber)+" 脚 "+(safe(p.net)||"未分配")).join("，")+"。";
  }
  if(kind==="address") {
    const sensors=inspectSensors(b);
    if(!/eeprom|24lc256|存储器/i.test(text) && sensors.length){
      const memory=boardFacts("EEPROM地址",b);
      return [memory,...sensors.map(s=>s.detail+"。"+s.issues.join("。"))].filter(Boolean).join("\n\n");
    }
    const chips=b.components.filter(c=>/^24LC256(?:-|$)/i.test(c.properties.key.manufacturerId??""));
    if(!chips.length || chips.length>8)return;
    const entries=[],seen=new Set<number>();
    for(const c of chips) {
      const pad=(n:string)=>pins(c.id).find(p=>p.padNumber===n)?.net;
      const nets=["3","2","1"].map(pad);
      if(nets.some(n=>n!=="GND" && n!=="+3V3") || pad("5")!=="SDA" || pad("6")!=="SCL")return;
      const bits=nets.map(n=>n==="GND"?"0":"1").join(""),addr=0x50+parseInt(bits,2);
      seen.add(addr);
      entries.push("| "+safe(c.designator)+" | "+bits+" | 0x"+addr.toString(16)+" |");
    }
    return "24LC256 七位地址"+(seen.size<entries.length?"有冲突":chips.length>1?"互不冲突":"由地址脚确定")+"。\n\n| 位号 | A2 A1 A0 | 地址 |\n|---|---|---|\n"+entries.join("\n")+"\n\n按 3、2、1 脚的网络计算，实际应答需上电扫描。";
  }
  if(kind==="pull") {
    const q=text.normalize("NFKC").replace(/\s/g,"");
    const cap=Number(q.match(/(\d+(?:\.\d+)?)pf/i)?.[1]),freq=Number(q.match(/(\d+(?:\.\d+)?)khz/i)?.[1]);
    if(/频率|khz|hz|上升|速率|多快|能跑/i.test(q) && (!(cap>0 && cap<=10000) || freq!==400 && freq!==100))return;
    const lines=[],rise:number[]=[];
    for(const n of ["SDA","SCL"]) {
      const links=b.components.filter(c=>/^R\d+$/.test(c.designator??"") && pins(c.id).length===2 &&
        pins(c.id).some(p=>p.net===n) && pins(c.id).some(p=>p.net==="+3V3"));
      if(links.length!==1)return;
      const resistor=links[0]!,value=parsePassiveValue(resistor.properties.key.value,"R");
      if(!value)return;
      lines.push(n+" 由 **"+resistor.designator+" · "+value/1000+" kΩ** 上拉至 3.3 V");
      rise.push(value*.0008473*cap);
    }
    if(Number.isFinite(freq)) {
      const t=rise;
      const limit=freq===400?300:1000;
      return lines.join("，")+"。\n\n按每线 "+cap+" pF 估算，上升时间分别为 "+t.map(n=>Math.round(n)+" ns").join("、")+"。"+
        (t.some(n=>n>limit)?"超过 "+freq+" kHz 的 "+limit+" ns 上限，不能保证稳定运行。":"低于 "+limit+" ns，仍需核对灌电流和实际波形。");
    }
    if(/pf/i.test(q))return;
    return lines.join("，")+"。";
  }
}
