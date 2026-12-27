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
  locks: { holes: boolean; connectors: boolean; power: boolean; designators: string[] };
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

export function parseWish(input: string, options: WishOptions = {}, progress?: Progress) {
  progress?.("解析需求与工艺");
  const text = input.normalize("NFKC").trim().toLowerCase().replace(/(\d)点(\d)/g, "$1.$2");
  const {patch,hits} = matchOrder(text);
  const isProcessQuestion = !!hits.length && /能不能|可以吗|能否|可否|支持|可不可以|是否|怎么样|多少钱|怎么|吗|[?？]|免费|收费/.test(text);
  progress?.("核对板层和供电", hits.length ? "命中 "+hits.join("、") : "未指定新工艺");
  // 旧 API 的显式层数、电压是约束，表单中的偏好可被对话指令替换。
  const {layers:fixedLayers,voltage:fixedVoltage,order:preferences,...fields} = options;
  const config = readOrder({...fields,...preferences});
  const reasons: string[] = [];
  if (!text) reasons.push("请先描述要制作的电路板。");
  const voltages = [...text.matchAll(/(-?\d+(?:\.\d+)?)\s*(?:v|伏)/g)].map(m => Number(m[1]));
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

  progress?.("检查设计范围", layers[0]+" 层 · "+(voltages[0] ?? "自动") + (voltages.length ? " V" : ""));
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
  if (/大电流|高电流|(?:^|[^\d.])(?:[2-9]|\d{2,})(?:\.\d+)?\s*(?:a\b|安培?)/.test(request))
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
  progress?.("生成工艺提示", reasons.length+" 条设计限制");
  if (fixedLayers !== undefined && [1,2,4].includes(fixedLayers)) config.layers = fixedLayers;
  if (fixedVoltage === 3.3 || fixedVoltage === 5) config.voltage = fixedVoltage;
  const order = readOrder({...config,...patch});
  const {notes,summary,selected} = orderInfo(order);
  const labels = Object.keys(patch).map(k=>selected[k]?.label ?? hits[0]).join("、");
  const answer = isProcessQuestion ? (reasons.length ? reasons.join(" ") :
    "可以选用"+labels+"。") + notes.join(" ") : undefined;
  const locked = (what: string) => new RegExp("(锁定|固定|保护|保持).{0,8}" + what + "|" + what + ".{0,6}(不动|不变|锁定)").test(text);
  const resolvedPackage = smd && tht ? "MIXED" : smd ? "SMD" : /dip/.test(request) ? "DIP" : forcedPackage ?? "THT";
  if (smd && !reasons.length) {
    notes.push(finePitchSmd
      ? "包含细间距贴片封装（如 QFN/BGA/0201/0402），建议使用钢网、回流焊或嘉立创 SMT 贴片。"
      : "包含贴片封装（SMD），0603/0805/SOIC 可用热风枪或细头烙铁焊接。");
  }
  const spec: WishSpec = {
    order,
    voltage: voltages[0] ?? 3.3, layers: Number.isNaN(layers[0]) ? null : layers[0] ?? 2,
    packageType: resolvedPackage, boardMm,
    modules: modules.filter(([, re]) => re.test(request)).map(([name]) => name),
    devices: devices.filter(([, re]) => re.test(request)).map(([name]) => name),
    locks: {
      holes: !!options.lockHoles || locked("安装孔"),
      connectors: !!options.lockConnectors || locked("(排针|连接器|接口)"),
      power: !!options.lockPower || locked("(电源|gnd)"),
      designators: [...new Set([...text.matchAll(/(?:锁定|保持|固定|保护)\s*([a-z]+\d+)/g)].map(m => m[1]!.toUpperCase()))],
    },
  };
  progress?.(null, notes.length+" 条工艺提示");
  return { spec, blocked: reasons.length > 0, reasons, order, patch, hits, isProcessQuestion, answer, notes, summary };
}
