import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  buildNetGraph, extractComponents, extractPadNets, parseDocumentFile,
  parseProjectDirectory, parseRecordLine, restoreDocumentState, restoreProjectDocumentStates,
} from "../src/index.ts";

function record(type: string, id: string, data?: unknown) {
  return parseRecordLine(JSON.stringify({ type, id }) + "||" + (JSON.stringify(data) ?? "") + "|");
}

function link(id: string, num: string, element: string, padNet: string) {
  return record("PAD_NET", JSON.stringify(["PAD_NET", id, num, element]), { padNet });
}

describe("PCB 器件与网络", () => {
  it("仅提取设计文档中的有效实例，按 parentId 合并前后属性", () => {
    const records = [
      record("ATTR", "a", { parentId: "c", key: "Designator", value: "R1" }),
      record("COMPONENT", "c", {
        attrs: { "Unique ID": "u", DeviceName: '{"name":"R"}', Value: "10k" },
        x: 0, y: -4, angle: 90, layerId: 1, locked: false,
      }),
      record("ATTR", "b", { parentId: "c", key: "Footprint", value: "fp" }),
      record("COMPONENT", "removed", {}), record("COMPONENT", "removed"),
      link("c", "1", "e1", "N"),
    ];
    const state = restoreDocumentState({ records, docType: "PCB" }, 0);
    expect(extractComponents(state)).toMatchObject([{
      id: "c", uniqueId: "u", designator: "R1", footprint: "fp", deviceName: "R",
      x: 0, y: -4, angle: 90, layerId: 1, locked: false, attrs: { Value: "10k" },
    }]);
    for (const docType of ["FOOTPRINT", "DEVICE", "SYMBOL", "SCH_PAGE", undefined]) {
      expect(extractComponents({ ...state, docType })).toEqual([]);
      expect(extractPadNets({ ...state, docType })).toEqual([]);
    }
  });

  it("按三字段关联同号焊盘，补齐缺失网络的封装焊盘，区分独立孔和孤立引用", () => {
    const board = restoreDocumentState({ docType: "PCB", records: [
      link("c", "1", "a", "__proto__"), link("c", "1", "b", "old"),
      record("PAD_NET", '["PAD_NET", "c", "1", "b"]'),
      record("PAD_NET", "invalid", { padNet: "bad" }),
      link("c", "2", "d", ""), link("missing", "1", "a", "N"),
      record("COMPONENT", "c", { attrs: { Footprint: "fp", Designator: "U1" } }),
      record("PAD", "hole", { num: "", netName: "" }),
    ] }, 0);
    const fp = restoreDocumentState({ docType: "FOOTPRINT", uuid: "fp", records: [
      record("PAD", "a", { num: "1" }), record("PAD", "b", { num: "1" }),
      record("PAD", "d", { num: "2" }),
    ] }, 1);
    const pads = extractPadNets(board, [board, fp]);
    const graph = buildNetGraph(extractComponents(board), pads);
    expect(graph.nets["__proto__"]).toEqual([{ componentId: "c", designator: "U1", padNumber: "1" }]);
    expect(graph.singleEndedNets).toEqual(["__proto__"]);
    expect(graph.orphanPads).toMatchObject([{ componentId: "missing" }]);
    expect(graph.unconnectedPads.map(pad => pad.padElementId).sort()).toEqual(["b", "d", "hole"]);
    expect(graph.summary).toEqual({
      componentCount: 1, padCount: 5, netCount: 1, connectedPadCount: 1,
      unconnectedPadCount: 3, singleEndedNetCount: 1, orphanPadCount: 1,
    });
  });

  it("独立焊盘读取 netName，同一文件的不同 PCB 不混合", () => {
    const content = ["A", "B"].flatMap(netName => [
      '{"type":"DOCHEAD"}||{"docType":"PCB"}|',
      record("PAD", "p1", { num: "1", netName }).rawLine,
    ]).join("\n");
    const { documents } = restoreProjectDocumentStates(parseDocumentFile(content, "test.epcb2"));
    expect(documents.map(doc => extractPadNets(doc)[0]?.net)).toEqual(["A", "B"]);
  });
});

const sample = String.raw`D:\立创ai工具热身赛\LaserTimer-555-V1\project`;
it.skipIf(!existsSync(sample))("LaserTimer-555-V1 只读回归", async () => {
  const project = await parseProjectDirectory(sample);
  const file = project.pcbs.find(pcb => pcb.filePath.endsWith("PCB1.epcb2"))!;
  const { documents } = restoreProjectDocumentStates(file);
  const board = documents.find(doc => doc.docType === "PCB")!;
  const components = extractComponents(board);
  const pads = extractPadNets(board, documents);
  const graph = buildNetGraph(components, pads);
  expect(components.find(c => c.designator === "LDR1")).toMatchObject({
    id: "672ed34eeec87eea", uniqueId: "gge1", footprint: "e7b88fc152f1b1ba",
    deviceName: "GL5528(10-20)", x: 314.96063, y: 905.511811, angle: 0, layerId: 1,
  });
  expect(graph.summary).toEqual({
    componentCount: 35, padCount: 85, connectedPadCount: 81, netCount: 19,
    unconnectedPadCount: 4, singleEndedNetCount: 0, orphanPadCount: 0,
  });
  expect(graph.unconnectedPads.every(pad => pad.componentId === null)).toBe(true);
  expect(graph.nets.LIGHT).toHaveLength(2);
  expect(graph.nets.LIGHT).toContainEqual({ componentId: "672ed34eeec87eea", designator: "LDR1", padNumber: "2" });
  expect(graph.nets.GND).toHaveLength(19);
});
