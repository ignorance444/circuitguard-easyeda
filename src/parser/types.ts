export interface ParsedRecord {
  type: string;
  ticket?: number;
  id?: string | number;
  isTombstone: boolean;
  payload: unknown;
  rawLine: string;
  lineNumber: number;
}

export interface EmbeddedDocument {
  docType?: string;
  uuid?: string;
  records: ParsedRecord[];
}

export interface ParsedDocumentFile {
  filePath: string;
  totalRecords: number;
  tombstoneCount: number;
  typeCounts: Record<string, number>;
  preamble: ParsedRecord[];
  documents: EmbeddedDocument[];
}

export interface ProjectIndex {
  name: string;
  format: "folder";
  profile?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface ParsedProject {
  importLabel?: string;
  indexPath: string;
  index: ProjectIndex;
  schematics: ParsedDocumentFile[];
  pcbs: ParsedDocumentFile[];
}
