import type { ParsedRecord } from "../parser/types.ts";

export type RecordIdentity =
  | { kind: "composite"; parts: unknown[]; normalized: string }
  | { kind: "scalar"; value: string }
  | { kind: "singleton"; key: string };

export function parseRecordId(record: ParsedRecord): RecordIdentity {
  const { id, type } = record;
  if (id === undefined) return { kind: "singleton", key: type };
  if (typeof id === "string" && id.trimStart().startsWith("[")) {
    try {
      const parts: unknown = JSON.parse(id);
      if (Array.isArray(parts)) {
        return { kind: "composite", parts, normalized: JSON.stringify(parts) };
      }
    } catch {
      // 以 [ 开头的普通字符串也可能是合法 ID，原样保留。
    }
  }
  return { kind: "scalar", value: String(id) };
}

export function parsePadNetIdentity(record: ParsedRecord) {
  if (record.type !== "PAD_NET") return null;
  const id = parseRecordId(record);
  if (id.kind !== "composite" || id.parts.length !== 4) return null;
  const [tag, componentId, padNumber, padElementId] = id.parts;
  if (tag !== "PAD_NET" || typeof componentId !== "string" ||
      typeof padNumber !== "string" || typeof padElementId !== "string") return null;
  return { componentId, padNumber, padElementId };
}

// 只在单个文档的 Map 内使用。元组编码可区分无 ID、空字符串及含分隔符的 ID。
export function buildScopedKey(record: ParsedRecord): string {
  const id = parseRecordId(record);
  if (id.kind === "singleton") return JSON.stringify([record.type, id.kind]);
  return JSON.stringify([record.type, id.kind, id.kind === "scalar" ? id.value : id.normalized]);
}
