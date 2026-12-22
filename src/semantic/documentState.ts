import type { EmbeddedDocument, ParsedDocumentFile, ParsedRecord } from "../parser/types.ts";
import { buildScopedKey } from "./recordIdentity.ts";

export interface RestoreOptions {
  precedence?: "stream-order" | "ticket";
}

export interface DocumentState {
  docKey: string;
  docType?: string;
  uuid?: string;
  liveRecords: Map<string, ParsedRecord>;
  tombstones: ParsedRecord[];
  duplicatesResolved: number;
  typeCounts: Record<string, number>;
}

export function restoreDocumentState(
  doc: EmbeddedDocument,
  docIndex: number,
  { precedence = "stream-order" }: RestoreOptions = {},
): DocumentState {
  const { docType, uuid } = doc;
  const docKey = docType && uuid ? `${docType}:${uuid}` : `index:${docIndex}`;
  // 默认按流顺序后写覆盖，客户端增量保存的实际覆盖规则仍需更多样本核实。
  // ticket 模式稳定升序，缺失值排在最前，相同值按原顺序处理。
  const records = precedence === "ticket"
    ? [...doc.records].sort((a, b) => (a.ticket ?? -Infinity) - (b.ticket ?? -Infinity))
    : doc.records;
  const liveRecords = new Map<string, ParsedRecord>();
  const tombstones: ParsedRecord[] = [];
  const seen = new Set<string>();
  for (const record of records) {
    const key = buildScopedKey(record);
    seen.add(key);
    if (record.isTombstone) {
      liveRecords.delete(key);
      tombstones.push(record);
    } else {
      liveRecords.set(key, record);
    }
  }

  const typeCounts: Record<string, number> = Object.create(null);
  for (const { type } of liveRecords.values()) {
    typeCounts[type] = (typeCounts[type] ?? 0) + 1;
  }
  return {
    docKey, docType, uuid, liveRecords, tombstones,
    duplicatesResolved: records.length - seen.size,
    typeCounts,
  };
}

export function restoreProjectDocumentStates(file: ParsedDocumentFile, options?: RestoreOptions) {
  const documents = file.documents.map((doc, index) => restoreDocumentState(doc, index, options));
  return {
    filePath: file.filePath,
    documents,
    ...(file.preamble.length > 0 && {
      preamble: restoreDocumentState({ records: file.preamble }, -1, options),
    }),
  };
}
