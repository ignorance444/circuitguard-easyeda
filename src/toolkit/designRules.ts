import type { BoardSnapshot } from "../semantic/inspectBoard.ts";
import type { Finding } from "../sim/electricalPreflight.ts";

export const handSolderRules = "2 层直插/贴片（SMD）通用建议：100×100 mm 免费打样尺寸参考（以实际下单为准），安装孔孔壁距板边建议至少 1 mm，丝印避开焊盘，按电源脚检查近端去耦，检查极性、接插件防反插和返修空间；细间距贴片（QFN/BGA/0201）建议使用钢网、回流焊或 SMT 贴片。";

export function designRules(board: BoardSnapshot) {
  const result: Finding[] = [];
  function add(title:string, detail:string, suggestion:string, refs:string[], severity:"info"|"warning"="info") {
    result.push({title,detail,suggestion,refs,severity});
  }
  const xs:number[] = [], ys:number[] = [];
  for (const path of board.outlines) {
    if (!path) continue;
    const [tag,x,y,w,h] = path;
    if (tag==="R" && typeof x==="number" && typeof y==="number" && typeof w==="number" && typeof h==="number") {
      xs.push(x,x+w); ys.push(y,y-h);
    } else if (y==="L" && typeof tag==="number" && typeof x==="number" && typeof w==="number" && typeof h==="number") {
      xs.push(tag,w); ys.push(x,h);
    }
    if (xs.length>20000) break;
  }
  if (xs.length && xs.length<=20000) {
    const l = Math.min(...xs), r = Math.max(...xs), b = Math.min(...ys), t = Math.max(...ys);
    const width = (r-l)*.0254, height = (t-b)*.0254;
    const over = Math.max(width,height)>100.001;
    add("免费打样尺寸参考", "板框包围盒约 "+width.toFixed(2)+" × "+height.toFixed(2)+" mm",
      (over ? "超出" : "未超出")+" 100×100 mm，实际资格以下单页为准。",[],over?"warning":"info");
    for (const {x,y,width,height,id} of board.holes) {
      if (x===undefined || y===undefined) continue;
      const gap = Math.min(x-l-width/2,r-x-width/2,y-b-height/2,t-y-height/2)*.0254;
      if (gap<1) add("安装孔靠近板边",id+" 到外框估算余量 "+gap.toFixed(2)+" mm",
        "建议孔壁留出至少 1 mm，并核对螺柱净空。",[id],"warning");
    }
  }
  // 只判定文字锚点落入圆形近似焊盘的情形，限制大型工程的比对量。
  const pads = board.pads.filter(p=>"diameter" in p);
  const conflicts = new Set<string>();
  for (const s of [...board.silk, ...board.texts.filter(t => t.layerId === 3 || t.layerId === 4)].slice(0,Math.floor(2_000_000/Math.max(1,pads.length)))) {
    if (s.x===undefined || s.y===undefined) continue;
    for (const p of pads) {
      if (!("diameter" in p) || !p.diameter || (p.layerId===1 || p.layerId===2) && p.layerId!==Number(s.layerId)-2) continue;
      if (Math.hypot(s.x-p.x,s.y-p.y)<p.diameter/2) conflicts.add(s.value ?? p.padElementId);
    }
  }
  if (conflicts.size) add("丝印可能压焊盘",[...conflicts].join("、"),"文字锚点与焊盘近似范围重合，请复核开窗。",[...conflicts],"warning");
  const refs = (pattern: RegExp) => board.components.map(c=>c.designator ?? "").filter(s=>pattern.test(s));
  const polarized = refs(/^(LED|D|EC|C|U|Q|IC)\d/i);
  if (polarized.length) add("极性标识复核",polarized.join("、"),"核对有极性器件正负极与芯片 1 脚，装配后应可辨认。",polarized);
  const connectors = refs(/^(J|P|CN|CON|X)\d/i);
  if (connectors.length) add("接插件防反插与可达性",connectors.join("、"),"确认插拔方向、板边净空、防呆键和 1 脚标记。",connectors);
  const groundCaps = new Set<string>();
  for (const [net,ends] of Object.entries(board.graph.nets)) if (/^(?:[ADP]?GND|VSS|0)$/i.test(net))
    for (const e of ends) if (e.designator && /^C\d/i.test(e.designator)) groundCaps.add(e.designator);
  for (const [net,ends] of Object.entries(board.graph.nets)) {
    if (!/VCC|VDD|3V3|3\.3V|5V/i.test(net)) continue;
    const chips = ends.map(e=>e.designator || "").filter(s=>/^(U|IC)\d/i.test(s));
    if (!chips.length) continue;
    const cap = ends.some(e=>groundCaps.has(e.designator || ""));
    add("电源去耦复核",net+(cap ? " 有对地电容" : " 未识别对地电容"),
      "按数据手册逐个核对电源脚去耦和实际回流路径。",chips,cap?"info":"warning");
  }
  return result;
}
