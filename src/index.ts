export type * from "./parser/types.ts";
export { parseRecordLine, parseDocumentFile } from "./parser/recordParser.ts";
export { parseProjectDirectory, parseProjectSource } from "./parser/projectParser.ts";
export { probeCliCapabilities, type CliCapabilities } from "./cli/cliCompat.ts";
export type { RecordIdentity } from "./semantic/recordIdentity.ts";
export { parseRecordId, parsePadNetIdentity, buildScopedKey } from "./semantic/recordIdentity.ts";
export type { DocumentState, RestoreOptions } from "./semantic/documentState.ts";
export { restoreDocumentState, restoreProjectDocumentStates } from "./semantic/documentState.ts";
export { extractComponents, type PcbComponent } from "./semantic/componentExtractor.ts";
export { extractPadNets, type PadNet } from "./semantic/padNetExtractor.ts";
export { buildNetGraph, type NetEndpoint } from "./semantic/netGraph.ts";
export {
  resolveCliPath, doctor, formatValidate, openProject, invokeCode, closeSession,
  LcedaCliError, type CliResult,
} from "./cli/lcedaCli.ts";
export { parseWish, type WishOptions, type WishSpec } from "./wish/wishParser.ts";
export { inspectBoard, inspectProject, type BoardSnapshot } from "./semantic/inspectBoard.ts";
export { semanticDiff, type Locks } from "./diff/semanticDiff.ts";
export { runDrcOnTempCopy, runFormatAudit } from "./cli/drcRunner.ts";
