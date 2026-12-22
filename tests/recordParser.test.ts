import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseDocumentFile, parseProjectDirectory, parseRecordLine } from "../src/index.ts";

const head = '{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"page1"}|';
const tombstone = '{"type":"ATTR","ticket":34,"id":"e536"}|||';

describe("parseRecordLine", () => {
  it("保留记录头字段、载荷、原行与行号", () => {
    const line = '{"type":"NET","ticket":0,"id":"n1"}||{"name":"GND"}|';
    expect(parseRecordLine(line, 7)).toEqual({
      type: "NET", ticket: 0, id: "n1",
      isTombstone: false, payload: { name: "GND" },
      rawLine: line, lineNumber: 7,
    });
  });

  it("空载荷是墓碑，显式 JSON null 仍是普通记录", () => {
    expect(parseRecordLine(tombstone)).toMatchObject({
      type: "ATTR", ticket: 34, id: "e536", isTombstone: true, payload: null,
    });
    expect(parseRecordLine('{"type":"ATTR"}||null|').isTombstone).toBe(false);
  });

  it("允许省略尾随管道符", () => {
    expect(parseRecordLine(head.slice(0, -1)).payload).toEqual({ docType: "SCH_PAGE", uuid: "page1" });
    expect(parseRecordLine(tombstone.slice(0, -1)).isTombstone).toBe(true);
  });

  it("保留 JSON 字符串中的转义引号和管道符", () => {
    const header = { type: "ATTR", id: 'a"||b' };
    const line = JSON.stringify(header) + '||{"value":"x||y|"}|';
    expect(parseRecordLine(line)).toMatchObject({ id: header.id, payload: { value: "x||y|" } });
  });

  it.each(["invalid", "{||{}|", "{}||{}|", '{"type":"NET"}||{|', '{"type":"NET"}||{}||'])(
    "拒绝非法记录 %s", line => {
      expect(() => parseRecordLine(line)).toThrow(SyntaxError);
    },
  );
});

describe("parseDocumentFile", () => {
  it("按 DOCHEAD 分段，忽略空行但保留物理行号，统计包含墓碑", () => {
    const symbol = '{"type":"DOCHEAD"}||{"docType":"SYMBOL","uuid":"s1"}|';
    const content = [symbol, "  ", tombstone, head, '{"type":"NET"}||{}|', ""].join("\r\n");
    const file = parseDocumentFile(content, "P1.esch2");
    expect(file.totalRecords).toBe(4);
    expect(file.tombstoneCount).toBe(1);
    expect(file.typeCounts).toEqual({ DOCHEAD: 2, ATTR: 1, NET: 1 });
    expect(file.documents).toMatchObject([
      { docType: "SYMBOL", uuid: "s1", records: [{ type: "DOCHEAD" }, { lineNumber: 3 }] },
      { docType: "SCH_PAGE", uuid: "page1", records: [{ type: "DOCHEAD" }, { type: "NET" }] },
    ]);
  });

  it("保留首个 DOCHEAD 前的记录，空文件不产生文档", () => {
    expect(parseDocumentFile(tombstone + "\n" + head, "a.esch2").preamble).toHaveLength(1);
    expect(parseDocumentFile("\n \t\n", "b.esch2")).toMatchObject({ totalRecords: 0, documents: [] });
  });

  it("报错指向原文件和行号", () => {
    expect(() => parseDocumentFile(head + "\n\nbad", "P1.esch2")).toThrow("P1.esch2:3");
  });
});

it("只读扫描工程中的原理图与 PCB，跳过其他扩展名", async () => {
  const root = await mkdtemp(join(process.cwd(), ".circuitguard-test-"));
  try {
    const index = { name: "Demo", format: "folder", profile: { sheets: [] } };
    await writeFile(join(root, "Demo.eprj3"), JSON.stringify(index));
    const sch = join(root, "sch", "Main");
    await mkdir(sch, { recursive: true });
    await writeFile(join(sch, "P1.esch2"), head);
    await writeFile(join(sch, "P1.ecfg"), "skip");
    await mkdir(join(root, "pcb"));
    const pcb = join(root, "pcb", "PCB1.epcb2");
    const content = '{"type":"DOCHEAD"}||{"docType":"PCB"}|\n{"type":"PAD_NET"}||{}|';
    await writeFile(pcb, content);

    const project = await parseProjectDirectory(root);
    expect(project.index).toEqual(index);
    expect(project.schematics).toMatchObject([{ totalRecords: 1 }]);
    expect(project.pcbs).toMatchObject([{ typeCounts: { PAD_NET: 1 } }]);
    expect(await readFile(pcb, "utf8")).toBe(content);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
