import type { DocumentState } from "./documentState.ts";
import { extractComponents } from "./componentExtractor.ts";
import { parsePadNetIdentity, parseRecordId } from "./recordIdentity.ts";

export interface PadNet {
  componentId: string | null;
  padNumber: string;
  padElementId: string;
  net: string | null;
}

function netName(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function padKey(pad: Omit<PadNet, "net">) {
  return JSON.stringify([pad.componentId, pad.padNumber, pad.padElementId]);
}

function readPads(state: DocumentState, componentId: string | null): PadNet[] {
  const pads: PadNet[] = [];
  for (const record of state.liveRecords.values()) {
    const data = record.payload;
    if (record.type !== "PAD" || !data || typeof data !== "object") continue;
    const id = parseRecordId(record);
    if (id.kind !== "scalar") continue;
    const num = "num" in data ? data.num : undefined;
    pads.push({
      componentId, padElementId: id.value,
      padNumber: typeof num === "string" || typeof num === "number" ? String(num) : "",
      net: componentId === null && "netName" in data ? netName(data.netName) : null,
    });
  }
  return pads;
}

// 传入同文件的内嵌文档时，补齐实例封装中没有 PAD_NET 记录的焊盘。
export function extractPadNets(state: DocumentState, documents: readonly DocumentState[] = []): PadNet[] {
  if (state.docType !== "PCB") return [];
  const pads = new Map<string, PadNet>();
  for (const record of state.liveRecords.values()) {
    const identity = parsePadNetIdentity(record);
    if (!identity) continue;
    const data = record.payload;
    const net = data && typeof data === "object" && "padNet" in data ? netName(data.padNet) : null;
    pads.set(padKey(identity), { ...identity, net });
  }
  const footprints = new Map(documents.filter(doc => doc.docType === "FOOTPRINT" && doc.uuid)
    .map(doc => [doc.uuid, doc]));
  if (footprints.size) {
    const templates = new Map<DocumentState, PadNet[]>();
    let expanded = 0;
    for (const component of extractComponents(state)) {
      const footprint = footprints.get(component.footprint);
      if (!footprint) continue;
      const template = templates.get(footprint) ?? readPads(footprint, null);
      templates.set(footprint, template);
      if ((expanded += template.length) > 250_000) throw new Error("封装展开超过 25 万个焊盘，请拆分工程后重试。");
      for (const item of template) {
        const pad = { ...item, componentId:component.id, net:null };
        const key = padKey(pad);
        if (!pads.has(key)) pads.set(key, pad);
      }
    }
  }
  // 板级独立 PAD（包括安装孔）没有所属器件。
  return [...pads.values(), ...readPads(state, null)];
}
