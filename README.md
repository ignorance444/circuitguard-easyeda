# CircuitGuard · 电路变更审查官

**每一次改板，都知道自己改了什么。**

#嘉立创EDA AI生态热身赛

CircuitGuard 面向使用嘉立创 EDA 文件夹工程的硬件团队，希望让审查者能从一次提交中看出器件、封装和网络连接发生了哪些变化。

## 为什么需要它

一次换料可能同时改动器件属性、封装和焊盘连接。面对几百行文本差异，审查者很难快速回答“这次只想换电阻，为什么电源网络也变了？”同一个文件还可能包含多个内嵌文档和删除记录，按行数估计改动范围容易误判。

## 核心架构

**解析 → 标准化 → 语义差异 → 变更意图检查 → HTML/CI 门禁**

| 阶段 | 主要工作 |
| --- | --- |
| 解析 | 只读扫描工程，按 `DOCHEAD` 分段，保留原行、行号和墓碑 |
| 标准化 | 在各文档内还原有效记录，提取器件、引脚、焊盘与网络 |
| 语义差异 | 比较两个版本，列出器件增删、属性变化、连接变化 |
| 变更意图检查 | 将实际变化与声明的改板范围对照，标出超出范围的项目 |
| HTML/CI 门禁 | 输出可追溯的审查报告，按规则决定 CI 是否放行 |

## 快速开始

需要 Node.js 20 或更高版本。在仓库根目录安装开发依赖并验证。

```sh
npm install
npm run typecheck
npm test
npm run build
```

构建后可直接在 PowerShell 中运行以下示例。将末尾路径替换为包含 `.eprj3` 索引的工程目录。

```powershell
@'
import { parseProjectDirectory } from "./dist/index.js";
const project = await parseProjectDirectory(process.argv[2]);
console.log(project.index.name);
for (const file of [...project.schematics, ...project.pcbs]) {
  console.log(file.filePath, {
    records: file.totalRecords,
    tombstones: file.tombstoneCount,
    documents: file.documents.length,
    types: file.typeCounts,
  });
}
'@ | node --input-type=module - 'D:\EDA\Demo'
```

也可单独调用 `parseRecordLine(line, lineNumber = 1)` 或 `parseDocumentFile(content, filePath)`。解析器遇到非法记录会抛出异常，文件级错误包含路径和行号。详见[格式笔记](docs/eprj3-format-notes.md)。

## 当前进度与路线图

- **Day 1** 已实现记录、文档和工程三级解析，覆盖 `sch/**/*.esch2` 和 `pcb/**/*.epcb2`。当前统计包含墓碑和内嵌库文档，不能直接当作板上器件数量。
- **下一步** 用官方样例回归验证，再处理记录还原、器件标准化和 `PAD_NET` 连接关系。
- **后续** 实现跨版本语义差异、变更意图检查、HTML 报告和 CI 门禁。

各项目标和验证方式见[验收清单](TARGET_CHECKLIST.md)。项目采用 [MIT 许可证](LICENSE)。
