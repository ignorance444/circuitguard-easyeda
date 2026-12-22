import { describe, expect, it } from "vitest";
import {
  buildScopedKey, parseDocumentFile, parsePadNetIdentity, parseRecordId, parseRecordLine,
  restoreDocumentState, restoreProjectDocumentStates,
} from "../src/index.ts";

const head = '{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"page1"}|';
const attr = '{"type":"ATTR","ticket":33,"id":"e536"}||{"value":"old"}|';
const deleted = '{"type":"ATTR","ticket":34,"id":"e536"}|||';
const added = '{"type":"ATTR","ticket":35,"id":"e536"}||{"value":"new"}|';
const attrKey = buildScopedKey(parseRecordLine(attr));
const padId = '["PAD_NET","af904f310668056e","2","e15"]';

function record(type: string, id?: string | number) {
  return parseRecordLine(JSON.stringify({ type, id }) + "||{}|");
}

describe("记录身份", () => {
  it.each([
    ["PAD_NET", padId, ["PAD_NET", "af904f310668056e", "2", "e15"]],
    ["NET", '["NET",""]', ["NET", ""]],
    ["RULE_SELECTOR", '["RULE_SELECTOR",["NET",""]]', ["RULE_SELECTOR", ["NET", ""]]],
  ] as const)("解析 %s 的复合 ID 并规范化空白", (type, normalized, parts) => {
    const spaced = record(type, " " + normalized.replaceAll(",", ", "));
    expect(parseRecordId(spaced)).toEqual({ kind: "composite", parts, normalized });
    expect(buildScopedKey(spaced)).toBe(buildScopedKey(record(type, normalized)));
  });

  it("保留数字、损坏的数组字符串和非数组 ID，隔离单例与不同类型", () => {
    expect(parseRecordId(record("ATTR", 0))).toEqual({ kind: "scalar", value: "0" });
    for (const value of ["[broken", "{}", ""]) {
      expect(parseRecordId(record("ATTR", value))).toEqual({ kind: "scalar", value });
    }
    expect(parseRecordId(parseRecordLine(head))).toEqual({ kind: "singleton", key: "DOCHEAD" });
    expect(buildScopedKey(record("META"))).not.toBe(buildScopedKey(record("META", "")));
    expect(buildScopedKey(record("META", 0))).not.toBe(buildScopedKey(record("ATTR", 0)));
  });

  it("按实测字段顺序提取 PAD_NET 身份", () => {
    expect(parsePadNetIdentity(record("PAD_NET", padId))).toEqual({
      componentId: "af904f310668056e", padNumber: "2", padElementId: "e15",
    });
  });

  it("拒绝错误类型、标签、长度及非字符串字段", () => {
    expect(parsePadNetIdentity(record("NET", padId))).toBeNull();
    for (const id of [undefined, "plain", '["NET","c","2","e"]', '["PAD_NET","c","2"]',
      '["PAD_NET","c","2","e",0]', '["PAD_NET",null,"2","e"]',
      '["PAD_NET","c",2,"e"]', '["PAD_NET","c","2",[]]']) {
      expect(parsePadNetIdentity(record("PAD_NET", id))).toBeNull();
    }
  });
});

describe("文档状态还原", () => {
  it("墓碑删除对象，保留删除记录，统计只包含有效记录", () => {
    const file = parseDocumentFile([head, attr, deleted].join("\n"), "P1.esch2");
    const result = restoreProjectDocumentStates(file);
    const state = result.documents[0]!;
    expect(result).not.toHaveProperty("preamble");
    expect(state.liveRecords.has(attrKey)).toBe(false);
    expect(state.tombstones).toEqual([parseRecordLine(deleted, 3)]);
    expect(state.typeCounts).toEqual({ DOCHEAD: 1 });
    expect(state.duplicatesResolved).toBe(1);
  });

  it("删除后重加同键，保留历史墓碑", () => {
    const records = [attr, deleted, added].map(line => parseRecordLine(line));
    const state = restoreDocumentState({ records }, 7);
    expect(state.docKey).toBe("index:7");
    expect(state.liveRecords.get(attrKey)).toEqual(records[2]);
    expect(state.tombstones).toEqual([records[1]]);
    expect(state.duplicatesResolved).toBe(2);
    expect(state.typeCounts).toEqual({ ATTR: 1 });
  });

  it("前置段和两个 DOCHEAD 各自处理同一 ID，孤立墓碑也保留", () => {
    const content = [added, head, attr, head.replace("page1", "page2"), deleted].join("\n");
    const result = restoreProjectDocumentStates(parseDocumentFile(content, "P1.esch2"));
    expect(result.filePath).toBe("P1.esch2");
    expect(result.preamble?.liveRecords.get(attrKey)?.payload).toEqual({ value: "new" });
    expect(result.documents).toMatchObject([
      { docKey: "SCH_PAGE:page1", docType: "SCH_PAGE", uuid: "page1", duplicatesResolved: 0 },
      { docKey: "SCH_PAGE:page2", tombstones: [{ lineNumber: 5 }], duplicatesResolved: 0 },
    ]);
    expect(result.documents[0]!.liveRecords.get(attrKey)?.payload).toEqual({ value: "old" });
    expect(result.documents[1]!.liveRecords.has(attrKey)).toBe(false);
  });

  it("完整保留未知类型及来源", () => {
    const unknown = parseRecordLine('{"type":"FUTURE","id":"x"}||{"nested":[1,null]}|', 9);
    const state = restoreDocumentState({ records: [unknown] }, 0);
    expect(state.liveRecords.get(buildScopedKey(unknown))).toEqual(unknown);
    expect(state.typeCounts).toEqual({ FUTURE: 1 });
  });

  it("默认流顺序和 ticket 模式对乱序删除给出不同结果，均不修改输入", () => {
    const file = parseDocumentFile([head, added, deleted].join("\n"), "P1.esch2");
    const before = structuredClone(file);
    Object.freeze(file.documents[0]!.records);
    const stream = restoreProjectDocumentStates(file);
    expect(stream.documents[0]!.liveRecords.has(attrKey)).toBe(false);
    expect(restoreProjectDocumentStates(file, { precedence: "stream-order" })).toEqual(stream);
    const sorted = restoreProjectDocumentStates(file, { precedence: "ticket" });
    expect(sorted.documents[0]!.liveRecords.get(attrKey)?.payload).toEqual({ value: "new" });
    expect(file).toEqual(before);
  });

  it("相同 ticket 按流顺序后写覆盖，缺失 ticket 先处理", () => {
    const records = [parseRecordLine(attr), { ...parseRecordLine(added), ticket: 33 }, record("ATTR", "e536")];
    const state = restoreDocumentState({ records }, 0, { precedence: "ticket" });
    expect(state.liveRecords.get(attrKey)).toEqual(records[1]);
  });
});
