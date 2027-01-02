import { matchOrder, readOrder, orderInfo, type Size } from "../config/pcbOrderSchema.ts";
import type { Progress } from "../progress.ts";

export interface WishOptions {
  [option: string]: unknown;
  order?: Record<string, unknown>;
  boardMm?: Size;
  voltage?: number;
  layers?: number;
  packageType?: string;
  lockHoles?: boolean;
  lockConnectors?: boolean;
  lockPower?: boolean;
}

export interface WishSpec {
  order?: ReturnType<typeof readOrder>;
  voltage: number;
  layers: number | null;
  packageType: string;
  boardMm: { width: number; height: number } | null;
  modules: string[];
  devices: string[];
  locks: { holes: boolean; connectors: boolean; power: boolean; designators: string[]; outline?:boolean; nets?:string[] };
}

const modules = [
  ["GPIO", /gpio|通用输入输出/], ["I²C", /i2c|iic/], ["UART", /uart|串口/],
  ["SPI", /spi/], ["定时", /555|定时|延时/], ["光感", /光敏|光照/],
  ["存储", /eeprom|存储/], ["指示", /led|指示灯|发光二极管/],
  ["按键输入", /按钮|按键/], ["蜂鸣报警", /蜂鸣|报警/],
] as const;
const devices = [
  ["LED", /led|指示灯|发光二极管/], ["按键", /按键|按钮/], ["排针", /排针/], ["排母", /排母/],
  ["电阻", /电阻/], ["电容", /电容/], ["光敏电阻", /光敏/], ["蜂鸣器", /蜂鸣/],
  ["555", /555/], ["EEPROM", /eeprom|24c\d+/], ["电位器", /电位器/], ["端子", /端子/],
] as const;

// 前后端共用演示输入。只有完整匹配的制作指令才触发模板，不能截掉额外约束。
export const labs=[
  {kind:"gpio",start:"帮我设计一块 3.3V 的两层手焊实验板，有一颗红色指示灯和一个按键，使用 8Pin 排母连接外部单片机，板子不超过 60×40mm。",
    extend:"再加一颗绿色 LED，使用空闲 GPIO，其他器件都不要移动。",conflict:"把已锁定的主排母移动到另一侧。"},
  {kind:"i2c",start:"做一块 3.3V 的 I²C 存储器实验板，使用直插 EEPROM，带一个四针 I²C 排母和必要的上拉、去耦电路，支持外接控制器。",
    extend:"再增加一颗相同的 EEPROM，不改变原来那颗的地址，也不要移动原来的接口。",conflict:"强制要求第二颗 EEPROM 使用相同地址。"},
  {kind:"multi",start:"给我做一块 3.3V 的手焊外设验证底板，有外部控制器排母、I²C 模块接口、UART 调试接口、SPI 存储器和一颗状态指示灯。板框不超过 100×70mm，所有外部接口尽量靠板边。",
    extend:"在保留所有接口和 SPI 电路的前提下，增加一颗 I²C EEPROM 和一个用户按键，使用预留引脚。",conflict:"把空闲区域设置为禁止放置，再要求继续新增器件。"},
] as const;
export function labAction(input:string) {
  const clean=(s:string)=>s.normalize("NFKC").replace(/[\s,、。.!]/g,"").toLowerCase();
  const key=clean(input);
  for(const {kind,start,extend} of labs) {
    if(key===clean(start)) return {kind,extended:false};
    if(key===clean(extend)) return {kind,extended:true};
  }
}

export type PartEdit={op:"remove";ref:string}|{op:"add";ref:string;code:string;pins:Record<string,string>};
export type PartRequest={edits:PartEdit[];error?:string};

export type SensorWish={model?:"AHT20"|"HDC1080";another:boolean};

// 只有整句明确要求安装一颗器件才改板，疑问、否定、复合指令均不截取执行。
export function parseSensorWish(input:string):SensorWish|undefined {
  const text=input.normalize("NFKC").trim().replace(/\s+/g,"").toUpperCase().replace(/[!。]+$/,"");
  const m=text.match(/^(?:请)?(?:帮我|给我|麻烦你)?(?:(?:在|给)(?:这块|当前|这个)?(?:电路板|板子?|PCB|工程)上?)?(再)?(?:自动)?(?:增加|新增|添加|加装|装上|加上|加|接入|接上|装)(?:[一1]?[颗个枚只])?(?:I2C)?(.*?)(?:[,并]*(?:自动)?(?:接线|布局布线|布线))?(?:吧)?$/);
  if(!m)return;
  const name=m[2]!.replace(/(?:温湿度|温度和湿度|温度湿度)(?:传感器|感测器|检测芯片|传感芯片)/,"#");
  const another=!!m[1];
  if(name==="#")return {another};
  const model=name.match(/^(?:#)?(AHT20|HDC1080)(?:#|传感器)?$/)?.[1];
  if(model==="AHT20" || model==="HDC1080")return {model,another};
}

// 显式位号和脚号才是可执行的改版指令。整句解析失败时不执行其中某一项。
export function parsePartEdit(input:string):PartRequest|undefined {
  const s=input.normalize("NFKC").trim().toUpperCase().replace(/[。!]+$/,"");
  if(!s || /[?吗呢]|能否|能不能|可以|建议|是否|怎么|为什么|如何|如果|假设|不要|先不|先别|不想|别删|不删|不加|仅讨论|只问|只看|无需/.test(s))return;
  const start=/^(?:请帮我|请|帮我|给我)?\s*(?:再)?(移除|删除|删掉|去掉|添加|新增|增加|加上|加装|加)\s*(?:一[颗个只枚])?\s*/;
  if(!start.test(s) || !/(?:C\d{4,}|(?:删除|删掉|移除|去掉)\s*(?:器件|位号)?\s*[A-Z]+(?:\d+|_\w+)\b)/.test(s))return;
  const edits:PartEdit[]=[];
  const fail=(error:string)=>({edits:[],error:error+"。本次未改动工程。"});
  const lines=s.split(/\s*(?:[;\n。]+|,\s*(?=(?:再)?(?:添加|新增|增加|移除|删除|删掉|去掉)))\s*/).filter(Boolean);
  if(lines.length>12)return fail("单次最多处理 12 个器件，请分批改版");
  for(const line of lines) {
    const verb=line.match(start);
    if(!verb)return fail("无法识别整条指令，请用分号分隔每个增删动作");
    const rest=line.slice(verb[0].length).replace(/(?:器件|位号|料号|编号|立创)\s*[:=]?\s*/g,"").trim();
    if(/移除|删除|删掉|去掉/.test(verb[1]!)) {
      if(!/^[A-Z][A-Z0-9_]{0,30}(?:\d|_[A-Z0-9]+)$/.test(rest))return fail("请指定一个完整删除位号，例如「删除 C9」");
      edits.push({op:"remove",ref:rest});
      continue;
    }
    const m=rest.match(/^([A-Z][A-Z0-9_]{0,30})[\s,、(]+([A-Z][A-Z0-9_]{0,30})\)?[\s,:、]*(.*)$/);
    if(!m)return fail("请指定料号、位号及逐脚接线，例如「新增 C9 C400087，1=+3V3，2=GND」");
    const [ref,code]=/^C\d{4,}$/.test(m[2]!)?[m[1]!,m[2]!]:[m[2]!,m[1]!];
    if(!/^C\d{4,12}$/.test(code) || !/^[A-Z][A-Z0-9_]*\d$/.test(ref))return fail("缺少有效的立创 C 编号或位号");
    const pins:Record<string,string>={};
    const pair=m[3]!.match(/^接(?:在)?\s*([+\w.-]+)\s*(?:和|与)\s*([+\w.-]+)\s*(?:之间)?$/);
    const list=pair?["1="+pair[1],"2="+pair[2]]:m[3]!.trim().split(/\s*[,、]\s*|\s+(?=(?:引脚)?\w+\s*(?:脚|=|接|:))/);
    for(const item of list){
      const p=item.match(/^(?:引脚)?([A-Z0-9_]{1,16})\s*(?:号?脚)?\s*(?:接到|接|连到|连接|=|:)\s*([+A-Z0-9_][A-Z0-9_+.-]{0,31})$/);
      if(!p || p[1]==="__PROTO__" || p[2]!.includes(".."))return fail(ref+" 请按「1=+3V3，2=GND」逐脚指定网络");
      if(Object.hasOwn(pins,p[1]!))return fail(ref+" 的 "+p[1]+" 脚重复指定");
      pins[p[1]!]=p[2]!;
    }
    edits.push({op:"add",ref,code,pins});
  }
  if(new Set(edits.map(e=>e.ref)).size!==edits.length)return fail("同一位号出现多次，请核对清单");
  return {edits};
}

export type LabEdit={
  ground?:boolean;
  color?:"green"|"red";pin?:number;memory?:boolean;button?:boolean;address?:number;pull?:3300|4700;
  error?:string;
};

// 仅将可以完整解释的动作转成改版参数。余下任何需求都要暂停，避免把半个指令送去制造。
export function parseLabEdit(input:string):LabEdit|undefined {
  let s=input.normalize("NFKC").toLowerCase().replace(/\s+/g,"");
  if(/[?吗呢]|能否|能不能|是否|如何|怎么|为什么|可以|建议|分析|评估|假如|如果|先别|先不|只问|只看|仅讨论|不想|不要(?:再)?加|不要改|别加|别改|不改板|不需要/.test(s))return;
  if(/^(?:请|帮我|请帮我|给我)?(?:给这块板|给板子|在这块板上)?(?:双面|双层|两面)?(?:铺|覆)(?:上|一层|双层|双面|满)?(?:地铜|gnd铜)[。!]*$/.test(s))return {ground:true};
  if(!/加|增|添|扩|补|换|设|改|调|装|接|挂/.test(s) || !/led|灯|按键|按钮|eeprom|24lc256|存储|上拉|r1|r2|u2|地址/.test(s))return;
  if(/做一块|设计一块|画一块|生成一块|新建|强制|相同地址|同一地址/.test(s))return;
  const edit:LabEdit={};
  const stop=(error:string)=>({error});
  s=s.replace(/(?:原有|原来|现有|其他|其余|所有|已有|之前的|原来的)?(?:的)?(?:接口|器件|元件|走线|位置|布局|排母|j1|u1|板框|spi电路|红灯)?(?:保持不变|都不要移动|不动|不要动|别动|不移动|照旧)/g,"")
    .replace(/(?:不动|别动|保留|不要移动|不改变|保持)(?:原有|原来的?|已有|现有|其他)?(?:接口|排母|器件|元件|布局|走线|板框|j1|spi电路|u1|红灯)(?:的位置|不变)?/g,"")
    .replace(/(?:使用|用|接到|接在|占用|在)(?:一个)?(?:空闲|预留|没用的|剩余)(?:的)?(?:gpio|引脚|脚|接口)/g,"")
    .replace(/^先(?=增加|加|装|补)/,"").replace(/一盏/g,"一颗");
  const addr=s.match(/0x([0-9a-f]+)/);
  if(addr) {
    edit.address=parseInt(addr[1]!,16);
    if(edit.address<0x50 || edit.address>0x57) return stop("24LC256 的七位地址应在 0x50–0x57 之间。");
    s=s.replace(addr[0],"");
  }
  const pin=s.match(/(?:j1[.-]|j1第|第)(\d+)(?:脚|号脚)?|gpio(\d+)/);
  if(pin) {edit.pin=pin[1]?Number(pin[1]):Number(pin[2])+2;s=s.replace(pin[0],"");}
  const ohms=s.match(/(3\.3k|4\.7k|3300|4700)(?:ω|欧姆|欧)?/);
  if(ohms && /上拉|r1.*r2/.test(s)) {
    edit.pull=ohms[1]!.startsWith("3")?3300:4700;
    s=s.replace(ohms[0],"").replace(/(?:两(?:个|只|颗|根)|一对|两路)?(?:总线|i2c|板载)?上拉(?:电阻)?/,"")
      .replace(/r1[、,和与+]?r2/,"").replace(/sda[、,和与+\/]?scl/,"");
  }
  const light=s.match(/(红|绿)(?:色)?(?:的)?(?:led(?:指示灯|灯)?|指示灯|灯)/);
  if(light) {edit.color=light[1]==="绿"?"green":"red";s=s.replace(light[0],"");}
  if(/(?:按键|按钮)/.test(s)){edit.button=true;s=s.replace(/(?:用户|普通|功能)?(?:按键|按钮)/,"");}
  if(/24lc256|eeprom|存储器/.test(s) && /加|增|添|扩|补|装|挂|接/.test(s)){
    edit.memory=true;s=s.replace(/(?:i2c)?(?:24lc256(?:eeprom)?|eeprom|存储器)/,"");
  }
  if(!edit.memory && !edit.color && !edit.button && !edit.pull && edit.address===undefined)return;
  if(edit.address!==undefined) s=s.replace(/(?:第[二2]颗|u2)(?:的)?(?:eeprom)?(?:地址)?/,"").replace(/(?:七位|7位)?地址/,"");
  s=s.replace(/(?:帮我|麻烦|请|给我|给|这块板上|这块板|板上|在|把|将|再|多|也|都|同时|另外|顺便|然后|并且|并|和|与|一起|及|一个|一只|一颗|一枚|1个|1颗|一|相同的|同款的?|追加|新增|增加|加装|添加|加上|加|扩展|补上|补|接到|接在|接|挂|装|使用|用|改成|换成|设成|设为|设置为|调到|改为|换为|调成|指定|为|到|的|[,.。!、;:+])/g,"");
  return s?stop("还有未核实的改动「"+s.slice(0,35)+"」，已暂停整次修改。请给出目标器件、地址或阻值。"):edit;
}

// 前端发送和服务端直出共用。疑问、评审、工艺咨询、否定句优先于制作动词。
export function isBuildWish(input:string) {
  if(labAction(input)) return true;
  const text = input.normalize("NFKC").toLowerCase().replace(/\s/g,"");
  const question = /[?吗呢嘛]|能否|能不能|可否|可不可以|是否|如何|怎么|怎样|为啥|什么|多少|多宽|多大|干嘛|请问|有没有|有啥|哪里|行不行|合适|可行|(?:可以|能)(?:做|画|用|设计|生成)/;
  const review = /建议|问题|风险|分析|评审|评估|检查[一下板电]|看[看下]|查看|帮我看|这[个块张]|已有|现有|原来|做过的|做的|画的|设计的|线宽|宽线|载流|阻抗计算|教程|步骤|报价|介绍|讲解|解释/;
  const negated = /(?:不想|不要|别|无需|不用|禁止|先不|不)(?:给我|帮我|直接|自动)*(?:制作|生成|做|画|设计|建板|出板)|(?:只|仅|先)(?:要|需|做|给我|出)*(?:规划|方案)|只想问/;
  if (question.test(text) || review.test(text) || negated.test(text)) return false;
  return /(?:画|制作|做|生成|设计|许愿|弄|我想要|给我来).*(?:板|pcb|电路|定时|延时|闪灯|闪光|闪烁|led|指示灯|按键|蜂鸣|555)/.test(text);
}

export function coreChip(text:string) {
  return text.normalize("NFKC").match(/(?:esp[- ]?32(?:[- ]?[sch]\d)?|stm[- ]?32|rp[- ]?2040)/i)?.[0].toUpperCase();
}

export function parseWish(input: string, options: WishOptions = {}, progress?: Progress) {
  progress?.("正在看你的需求…");
  const text = input.normalize("NFKC").trim().toLowerCase().replace(/(\d)点(\d)/g, "$1.$2");
  const {patch,hits} = matchOrder(text);
  const isProcessQuestion = !!hits.length && /能不能|可以吗|能否|可否|支持|可不可以|是否|怎么样|多少钱|怎么|吗|[?？]|免费|收费/.test(text);
  // 旧 API 的显式层数、电压是约束，表单中的偏好可被对话指令替换。
  const {layers:fixedLayers,voltage:fixedVoltage,order:preferences,...fields} = options;
  const config = readOrder({...fields,...preferences});
  const reasons: string[] = [];
  if (!text) reasons.push("请先描述要制作的电路板。");
  const voltages = [...text.replace(/(?<![\d.])3v3(?!\d)/g,"3.3v").matchAll(/(-?\d+(?:\.\d+)?)\s*(?:v|伏)/g)].map(m => Number(m[1]));
  if (fixedVoltage !== undefined) voltages.push(fixedVoltage);
  else if (!voltages.length && patch.voltage !== "auto" && config.voltage !== "auto") voltages.push(Number(config.voltage));

  if (voltages.some(v => v !== 3.3 && v !== 5) || new Set(voltages).size > 1)
    reasons.push("仅支持外部稳压 3.3 V 或 5 V 单电源，请核对电压。");

  const layerNames = new Map([..."零一二三四五六七八九十"].map((n, i) => [n, i]));
  layerNames.set("单", 1).set("双", 2).set("两", 2);
  const layers = [...text.matchAll(/(\d+|[单双一二两三四五六七八九十多]+)\s*(?:层|layers?)/g)]
    .map(([, n]) => layerNames.get(n!) ?? Number(n));
  if (fixedLayers !== undefined) layers.push(fixedLayers);
  else if (!layers.length) layers.push(Number(config.layers));
  if (layers.some(n => ![1, 2].includes(n)) || new Set(layers).size > 1)
    reasons.push("仅支持一层或两层铜板，请核对层数。");

  const request = text.replace(/(?:不使用|不要|无需|禁止|不用|不含|避免|拒绝|无)\s*(?:贴片|smd|smt|市电|高压|射频|大电流|高速差分)/g, "");
  const smd = /贴片|表面贴装|smd|smt|qfn|qfp|sop|soic|ssop|bga|sot[- ]?\d|0201|0402|0603|0805|1206/.test(request);
  const tht = /直插|通孔|tht|dip/.test(request);
  const finePitchSmd = /qfn|bga|0201|0402|lga|wson|dfn/.test(request);
  const forcedPackage = options.packageType;
  if (forcedPackage !== undefined) {
    if (!/^(?:tht|dip|直插|通孔|smd|smt|贴片|mixed|混装)$/i.test(forcedPackage))
      reasons.push("不支持的封装模式，请选择直插（THT）、贴片（SMD）或混装（MIXED）。");
    else if (smd && /^(?:tht|dip|直插|通孔)$/i.test(forcedPackage))
      reasons.push("当前限定为直插封装，如需使用贴片器件请切换为「贴片 SMD」或「直插+贴片」。");
  }
  if (/市电|高压|交流电|强电|220\s*(?:v|伏)|交流输入|mains/.test(request))
    reasons.push("禁止市电、交流输入及高压设计。");
  if (/大电流|高电流/.test(request) || [...request.matchAll(/(\d+(?:\.\d+)?)\s*(ma\b|毫安|a\b|安培?)/g)]
    .some(m=>Number(m[1]) >= (/^m|毫/.test(m[2]!) ? 2000 : 2)))
    reasons.push("不支持大电流负载。");
  if (/充电|放电|充放|电池|锂电|bms|tp4056/.test(request))
    reasons.push("不支持电池供电及充放电管理。");
  if (/射频|蓝牙|wi-?fi|天线|无线|\brf\b|2\.4\s*ghz/.test(request))
    reasons.push("不支持射频、无线或天线设计。");
  if (/高速|差分|阻抗控制|usb\s*[23]|hdmi|pcie|以太网|ddr/.test(request))
    reasons.push("不支持高速接口、差分对及阻抗控制。");

  const boardMm = (patch.boardMm as Size | undefined) ?? options.boardMm ?? (options.order ? config.boardMm : null);
  if (boardMm && Object.values(boardMm).some(n => !Number.isFinite(n) || n <= 0)) {
    reasons.push("板框长宽必须是有效的正数。");
    delete patch.boardMm;
  }
  if (fixedLayers !== undefined && [1,2,4].includes(fixedLayers)) config.layers = fixedLayers;
  if (fixedVoltage === 3.3 || fixedVoltage === 5) config.voltage = fixedVoltage;
  const order = readOrder({...config,...patch});
  const {notes,summary,selected} = orderInfo(order);
  const labels = Object.keys(patch).map(k=>selected[k]?.label ?? hits[0]).join("、");
  const answer = isProcessQuestion ? (reasons.length ? reasons.join(" ") :
    "可以选用"+labels+"。") + notes.join(" ") : undefined;
  const locked = (what: string) => new RegExp("(锁定|固定|保护|保持|锁住)\\s*(?:所有|全部|原有|现有)?\\s*" + what +
    "|" + what + "\\s*(?:的?位置|尺寸|走线)?\\s*(不动|不变|锁定)").test(text.replace(/解除锁定/g,"解锁"));
  const resolvedPackage = smd && tht ? "MIXED" : smd ? "SMD" : /dip/.test(request) ? "DIP" : forcedPackage ?? "THT";
  if (smd && !reasons.length) {
    notes.push(finePitchSmd
      ? "包含细间距贴片封装（如 QFN/BGA/0201/0402），建议使用钢网、回流焊或嘉立创 SMT 贴片。"
      : "包含贴片封装（SMD），0603/0805/SOIC 可用热风枪或细头烙铁焊接。");
  }
  const references=/(?:锁定|保持|固定|保护|锁住)\s*((?:[a-z]+\d+|[a-z]+_\w+)(?:\s*[、,和与]\s*(?:[a-z]+\d+|[a-z]+_\w+))*)/g;
  const refs=[...text.replace(/解除锁定/g,"解锁").matchAll(references)].flatMap(m=>m[1]!.split(/\s*[、,和与]\s*/));
  for (const m of text.matchAll(/\b([a-z]+\d+|[a-z]+_\w+)\s*(?:位置)?(?:不能动|不要动|不动|不变|锁定)/g)) refs.push(m[1]!);
  const namedNets=[...text.replace(/解除锁定/g,"解锁").matchAll(/(?:锁定|保护|固定|锁住)\s*(?:(?:网络|走线)\s*([+\w.-]+)|(gnd|vcc|vdd|vbus|\+3v3|\+5v)\b)/g)]
    .map(m=>(m[1]??m[2])!.toUpperCase());
  const spec: WishSpec = {
    order,
    voltage: voltages[0] ?? (options.order && !coreChip(text) ? 5 : 3.3), layers: Number.isNaN(layers[0]) ? null : layers[0] ?? 2,
    packageType: resolvedPackage, boardMm,
    modules: modules.filter(([, re]) => re.test(request)).map(([name]) => name),
    devices: devices.filter(([, re]) => re.test(request)).map(([name]) => name),
    locks: {
      holes: !!options.lockHoles || locked("安装孔"),
      connectors: !!options.lockConnectors || locked("(排针|连接器|接口)"),
      power: !!options.lockPower || locked("电源(?!灯|指示灯)"),
      designators: [...new Set(refs.map(s=>s.toUpperCase()))],
      ...(locked("板框") ? {outline:true}:{}),
      ...(namedNets.length ? {nets:[...new Set(namedNets)]}:{}),
    },
  };
  progress?.(null, answer ?? summary);
  return { spec, blocked: reasons.length > 0, reasons, order, patch, hits, isProcessQuestion, answer, notes, summary };
}
