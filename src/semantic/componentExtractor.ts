import type { DocumentState } from "./documentState.ts";
import { parseRecordId } from "./recordIdentity.ts";
import { datasheet } from "../cli/libraryLookup.ts";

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
  silkColor?: string;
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

const clean = (s:string) => s.replace(/[\p{Cc}\p{Cf}]/gu,"").trim();
const mm = (mil?:number) => mil===undefined ? undefined : Number((mil*.0254).toFixed(3));
const hex = (s:unknown) => typeof s==="string" && /^#[\da-f]{6}$/i.test(s) ? s : undefined;

// 实例优先于 DEVICE 默认属性。只展开简单值，不把库引用或原始 JSON 当作名称。
export function componentProperties(c:PcbComponent, defaults:Record<string,unknown>={}, footprintName?:string, ink?:string) {
  const a={...defaults,...c.attrs};
  const used=new Set(["Designator","Unique ID","DeviceName","FootprintName","Footprint","Device","Symbol","SymbolName"]);
  function get(...names:string[]) {
    for (const name of names) used.add(name);
    for (const name of names) {
      const v=a[name];
      if (typeof v==="string" && clean(v)) return clean(v);
      if (typeof v==="boolean" || typeof v==="number") return String(v);
    }
  }
  const bom=get("Add into BOM","Add Into BOM","Add into Bom","addIntoBom","加入BOM");
  const color=c.silkColor ?? hex(get("Silk Color","Silkscreen Color","silkColor")) ?? ink;
  const location={layerId:c.layerId,layerName:c.layerId===1?"顶层":c.layerId===2?"底层":undefined,
    xMm:mm(c.x),yMm:mm(c.y),rotation:c.angle,locked:c.locked,silkColor:color};
  const model=deviceName(get("3D Model Title","3D Model Name","Model3DName","model3D","3D Model"));
  const name=get("Name","name","名称");
  const ref=name?.match(/^=\{([^{}]+)\}$/)?.[1];
  const basic={id:c.id,name:ref && typeof a[ref]==="string" ? clean(a[ref]) : name,uniqueId:c.uniqueId,
    addIntoBom:/^(true|yes|1|是)$/i.test(bom ?? "") ? true : /^(false|no|0|否)$/i.test(bom ?? "") ? false : undefined,
    designator:c.designator,deviceName:c.deviceName ?? deviceName(a.DeviceName),
    footprintName:footprintName ?? deviceName(a.FootprintName),model3D:model && !/^[a-f0-9]{16,32}(?:\||$)/i.test(model) ? model : undefined};
  const key={manufacturer:get("Manufacturer","manufacturer","制造商"),
    manufacturerId:get("Manufacturer Part","Manufacturer Part Number","Manufacturer ID","manufacturerId","制造商编号"),
    supplier:get("Supplier","supplier","供应商"),supplierId:get("Supplier Part","Supplier ID","LCSC Part #","supplierId","供应商编号"),
    value:get("Value","value","值")};
  const extra:Record<string,string>=Object.create(null);
  const sheetKeys=["Datasheet","DataSheet","datasheet","数据手册"];
  for (const k of sheetKeys) used.add(k);
  const sheet=sheetKeys.map(k=>a[k]).find(v=>typeof v==="string" && v);
  const more={datasheet:typeof sheet==="string" ? datasheet(sheet) || undefined : undefined,
    description:get("Description","description","描述"),jlcClass:get("JLCPCB Part Class","JLCPCB Class","JLC Class","jlcClass","嘉立创库类别"),
    lcscPartName:get("LCSC Part Name","lcscPartName","立创元件名"),
    supplierFootprint:get("Supplier Footprint","Supplier Package","supplierFootprint","供应商封装"),extra};
  let count=0;
  for (const [name,v] of Object.entries(a)) {
    if (used.has(name) || !["string","number","boolean"].includes(typeof v)) continue;
    const k=clean(name), value=clean(String(v));
    if (!k || !value || /^[{\[]/.test(value) || /datasheet/i.test(k)) continue;
    extra[k]=value;
    if (++count===20) break;
  }
  return {location,basic,key,more} as const;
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
      silkColor: hex(data.silkColor ?? data.silkscreenColor),
    });
  }
  return components;
}
