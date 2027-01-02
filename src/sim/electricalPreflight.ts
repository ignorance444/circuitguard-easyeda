import { designRules } from "../toolkit/designRules.ts";
import { sensors } from "../toolkit/sensor.ts";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { BoardSnapshot } from "../semantic/inspectBoard.ts";
import type { Progress } from "../progress.ts";

export interface Finding {
  severity: "error" | "warning" | "info";
  title: string;
  detail: string;
  suggestion: string;
  refs: string[];
}
export interface CircuitSimulator {
  name: string;
  probe(): Promise<{available:boolean; hint:string}>;
  simulate?(netlist:string): Promise<unknown>;
}
export const ngspice: CircuitSimulator = {
  name:"ngspice",
  async probe() {
    try {
      const {stdout,stderr} = await promisify(execFile)("ngspice", ["--version"], {timeout:3500,windowsHide:true});
      const version = (stdout+"\n"+stderr).match(/ngspice[- ]+\d+(?:\.\d+)*/i);
      if (version) return {available:true, hint:"检测到 "+version[0]+"，尚未提供 SPICE 模型，未执行波形仿真。"};
    } catch { /* 未安装、超时或不可执行均不可用 */ }
    return {available:false,hint:"未检测到可用的 ngspice，仅执行网表预检，未生成波形。"};
  },
};

const normalize = (s:string) => s.trim().toUpperCase().replace(/^[+]/,"");
const power = /(?:^|[^A-Z0-9])(?:VCC|VDD|3V3|3\.3V|5V|V5|V3V3)(?:$|[^A-Z0-9])/;
const ground = /(?:^|[^A-Z0-9])(?:[ADP]?GND|VSS|GROUND|0)(?:$|[^A-Z0-9])/;

export function electricalPreflight(board: BoardSnapshot) {
  const {components,graph,pads,holes} = board;
  const findings: Finding[] = [];
  function add(severity:Finding["severity"],title:string,detail:string,suggestion:string,...refs:string[]) {
    findings.push({severity,title,detail,suggestion,refs:[...new Set(refs)]});
  }
  const labels = new Map<string,string>();
  const ids = new Map<string,string>();
  for (const c of components) {
    const label = c.designator?.trim();
    ids.set(c.id,label || c.id);
    if (!label) add("warning","缺少位号",c.deviceName || c.id,"请为器件分配唯一位号。",c.id);
    else {
      const key = normalize(label);
      const previous = labels.get(key);
      if (previous) add("error","重复位号",label,"重新编号并核对 BOM。",previous,label);
      labels.set(key,label);
    }
  }
  const connected = new Set<string>();
  const names = new Map<string,string>();
  let hasPower = false, hasGround = false;
  for (const [net,ends] of Object.entries(graph.nets)) {
    const key = normalize(net);
    const p = power.test(key), g = ground.test(key);
    hasPower ||= p;
    hasGround ||= g;
    if ((p && g) || /(?:VCC|VDD|3V3|5V)GND|GND(?:VCC|VDD|3V3|5V)/.test(key))
      add("error","电源与地同名风险",net,"请检查是否合并了电源网和地网，用 ERC 和 DRC 复核。",net);
    const previous = names.get(key);
    if (previous) add("warning","网络同名冲突",previous+" / "+net,"核对大小写、前缀及空格，确认是否需要合并。",previous,net);
    names.set(key,net);
    if (ends.length<2) add("warning",ends.length ? "单端网络" : "悬空网络",net+" 只有 "+ends.length+" 个端点",
      "检查是否漏接，确认测试点或预留接口的用途。",net,...ends.map(e=>e.designator || e.componentId || "").filter(Boolean));
    for (const e of ends) if (e.componentId) connected.add(e.componentId);
  }
  if (!hasPower) add("warning","未识别常见电源网","未找到 VCC、VDD、3V3 或 5V 等名称。","核对供电入口及自定义命名。");
  if (!hasGround) add("warning","未识别地网","未找到 GND 等地网名称。","核对地网名称与回流连接。");
  for (const [id,label] of ids) if (!connected.has(id))
    add("warning","孤立器件",label+" 没有有效连接焊盘。","核对封装焊盘映射，确认是否为机械件。",label);

  const endpoints = new Map<string,string>();
  const mechanical = new Set(holes.map(h=>h.id));
  for (const pad of pads) {
    if (pad.componentId===null && mechanical.has(pad.padElementId)) continue;
    const label = pad.componentId && ids.get(pad.componentId);
    if (!pad.net) {
      const code=components.find(c=>c.id===pad.componentId)?.properties.key.supplierId;
      const pin=sensors.find(s=>s.code===code)?.pins[Number(pad.padNumber)-1];
      if(pin==="NC" || pin==="EP"){
        add("info","传感器保留脚",label+"."+pad.padNumber+" "+pin+" 已悬空","按手册保持无电气连接。",...(label?[label]:[]));
        continue;
      }
      add("info","未分配网络的焊盘",(label || "独立焊盘")+" "+(pad.padNumber || pad.padElementId),
        "确认是否有意留空。",...(label ? [label] : []));
      continue;
    }
    // 仅检查同一物理焊盘，不能根据器件同时接电源和地推断短路。
    const key = JSON.stringify([pad.componentId,pad.padElementId]);
    const previous = endpoints.get(key);
    if (previous && ((power.test(normalize(previous)) && ground.test(normalize(pad.net))) ||
        (ground.test(normalize(previous)) && power.test(normalize(pad.net)))))
      add("error","疑似电源与地直连","同一焊盘关联 "+previous+" 和 "+pad.net,"复核焊盘网络和短路检查。",previous,pad.net,...(label ? [label] : []));
    endpoints.set(key,pad.net);
  }
  return findings.concat(designRules(board));
}

export async function runPreflight(board:BoardSnapshot, progress?:Progress, engine:CircuitSimulator=ngspice) {
  progress?.("检查网络与器件",board.components.length+" 个器件 · "+board.kpi.netCount+" 个网络");
  const findings = electricalPreflight(board);
  progress?.("探测 "+engine.name,findings.length+" 条提示");
  const simulator = {name:engine.name,...await engine.probe()};
  progress?.(null,simulator.hint);
  return {findings,simulator};
}
