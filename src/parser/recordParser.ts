import type { EmbeddedDocument, ParsedDocumentFile, ParsedRecord } from "./types.ts";

// 字符串中的管道符属于 JSON 数据，只认引号外的第一个 ||。
function findSeparator(line: string): number {
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    if (quoted && line[i] === "\\") i++;
    else if (line[i] === '"') quoted = !quoted;
    else if (!quoted && line.startsWith("||", i)) return i;
  }
  return -1;
}

export function parseRecordLine(line: string, lineNumber = 1): ParsedRecord {
  const separator = findSeparator(line);
  if (separator < 0) throw new SyntaxError("记录缺少 || 分隔符");

  const header: unknown = JSON.parse(line.slice(0, separator).trim());
  if (!header || typeof header !== "object" || !("type" in header) ||
      typeof header.type !== "string" || !header.type.trim()) {
    throw new SyntaxError("记录头缺少有效的 type");
  }
  const ticket = "ticket" in header ? header.ticket : undefined;
  const id = "id" in header ? header.id : undefined;
  if (ticket !== undefined && typeof ticket !== "number") {
    throw new SyntaxError("记录头的 ticket 应为数字");
  }
  if (id !== undefined && typeof id !== "string" && typeof id !== "number") {
    throw new SyntaxError("记录头的 id 应为字符串或数字");
  }

  const body = line.slice(separator + 2).trim().replace(/\|$/, "").trim();
  return {
    type: header.type,
    ticket,
    id,
    isTombstone: body === "",
    payload: body === "" ? null : JSON.parse(body),
    rawLine: line,
    lineNumber,
  };
}

function startDocument(payload: unknown): EmbeddedDocument {
  const doc: EmbeddedDocument = { records: [] };
  if (payload && typeof payload === "object") {
    if ("docType" in payload && typeof payload.docType === "string") doc.docType = payload.docType;
    if ("uuid" in payload && typeof payload.uuid === "string") doc.uuid = payload.uuid;
  }
  return doc;
}

export function parseDocumentFile(content: string, filePath: string, maxRecords = Infinity): ParsedDocumentFile {
  const file: ParsedDocumentFile = {
    filePath,
    totalRecords: 0,
    tombstoneCount: 0,
    typeCounts: Object.create(null),
    preamble: [],
    documents: [],
  };
  let records = file.preamble;
  // 大型归档按行扫描，避免为大量空行分配数组。
  for (let start = 0, index = 0; start < content.length; index++) {
    const end = content.indexOf("\n", start);
    const line = content.slice(start, end < 0 ? content.length : end).replace(/\r$/, "");
    start = end < 0 ? content.length : end + 1;
    if (!line.trim()) continue;
    if (file.totalRecords >= maxRecords) throw new Error(".epro2 记录过多，请拆分工程后重试。");
    let record: ParsedRecord;
    try {
      record = parseRecordLine(line, index + 1);
    } catch (error) {
      throw new SyntaxError(`${filePath}:${index + 1} ${String(error)}`, { cause: error });
    }

    if (record.type === "DOCHEAD" && !record.isTombstone) {
      const doc = startDocument(record.payload);
      file.documents.push(doc);
      records = doc.records;
    }
    records.push(record);
    file.totalRecords++;
    if (record.isTombstone) file.tombstoneCount++;
    file.typeCounts[record.type] = (file.typeCounts[record.type] ?? 0) + 1;
  }
  return file;
}
