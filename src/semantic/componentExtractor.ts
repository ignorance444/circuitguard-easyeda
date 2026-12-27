import type { DocumentState } from "./documentState.ts";
import { parseRecordId } from "./recordIdentity.ts";

export interface PcbComponent {
  id: string;
  designator?: string;
  uniqueId?: string;
  footprint?: string;
  deviceName?: string;
  x?: number;
  y?: number;
  angle?: number;
  layerId?: number;
  locked?: boolean;
  attrs: Record<string, unknown>;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function asString(value: unknown) {
  return typeof value === "string" ? value : undefined;
}

function deviceName(value: unknown) {
  if (typeof value !== "string" || !value.trimStart().startsWith("{")) return asString(value);
  try {
    const device: unknown = JSON.parse(value);
    return isObject(device) ? asString(device.name) : undefined;
  } catch {
    return undefined; // 原始值仍保留在 attrs 中。
  }
}

export function extractComponents(state: DocumentState, includeSchematic = false): PcbComponent[] {
  if (state.docType !== "PCB" && !(includeSchematic && ["SCH_PAGE","SCH"].includes(state.docType ?? ""))) return [];
  const attributes = new Map<string, Record<string, unknown>>();
  const components: PcbComponent[] = [];
  // ATTR 可以出现在实例之前或之后，按 parentId 关联，不依赖相邻行。
  for (const { type, payload } of state.liveRecords.values()) {
    if (type !== "ATTR" || !isObject(payload)) continue;
    const { parentId, key, value } = payload;
    if ((typeof parentId !== "string" && typeof parentId !== "number") || typeof key !== "string") continue;
    const id = String(parentId);
    const attrs = attributes.get(id) ?? Object.create(null);
    attrs[key] = value;
    attributes.set(id, attrs);
  }
  for (const record of state.liveRecords.values()) {
    const data = record.payload;
    if (record.type !== "COMPONENT" || !isObject(data)) continue;
    const identity = parseRecordId(record);
    if (identity.kind !== "scalar") continue;
    const id = identity.value;
    const attrs = { ...(isObject(data.attrs) ? data.attrs : {}), ...attributes.get(id) };
    components.push({
      id, attrs,
      designator: asString(attrs.Designator),
      uniqueId: asString(attrs["Unique ID"]),
      footprint: asString(attrs.Footprint),
      deviceName: deviceName(attrs.DeviceName),
      x: typeof data.x === "number" ? data.x : undefined,
      y: typeof data.y === "number" ? data.y : undefined,
      angle: typeof data.angle === "number" ? data.angle : undefined,
      layerId: typeof data.layerId === "number" ? data.layerId : undefined,
      locked: typeof data.locked === "boolean" ? data.locked : undefined,
    });
  }
  return components;
}
