# CircuitGuard · 强约束两层直插板许愿式硬件开发 Agent

**一句话造板，改需求不改坏**

**AI Agent 赛道 · 许愿式硬件开发**　#嘉立创EDA AI生态热身赛

CircuitGuard 面向教学、创客和手焊原型开发。目标是让用户用中文描述需求，生成可编辑的嘉立创 EDA 工程，再按追加需求局部改版，保护已经锁定的器件、板框和网络。

例如，先要求“做一块 3.3 V 的 GPIO 实验板，带一个 LED”，再要求“加一个按键，保持排针位置不变”。如果新增器件必须挪动已锁定的排针，Agent 应说明冲突并停止改版。

## Day 1–2 当前进度

- **Day 1 已完成**　只读扫描 `.eprj3` 文件夹工程，解析 `sch/**/*.esch2` 和 `pcb/**/*.epcb2`，按 `DOCHEAD` 分段，保留原行、行号和墓碑。
- **Day 2 已完成**　逐文档还原有效记录，识别复合 ID 和 `PAD_NET` 的三个身份字段。已用六个官方样例[回归验证](docs/eprj3-format-notes.md)。
- **下一步**　提取 PCB 器件并关联焊盘与网络。目前仅提供只读解析和状态还原，尚未实现工程生成、改版或制造导出。

## 双闭环架构（目标）

1. **首次生成**　把中文愿望转为 `WishSpec`，校验约束，按预算从白名单选型，生成原理图和双层 PCB 布局布线。回读候选工程，对照预期网表和设计约束，发现偏差就修正后复验。
2. **增量改版**　把追加需求转为 `ChangeSpec`，读取原工程和锁定项，计算影响范围。冲突时阻断并解释原因，否则局部修改、重布线，回读后用语义差异核对变更范围，拒绝越权修改。

两个闭环都计划通过官方 EPRJ3 Skill 写入候选工程，独立核查连通性、BOM、成本和关键指标，再用嘉立创 EDA 客户端检查 ERC、DRC，验证保存和制造文件导出。严重错误未解决时阻止发布。

## 首版边界契约（目标）

| 范围 | 支持 | 暂不支持 |
| --- | --- | --- |
| 工程 | 嘉立创 EDA 专业版 `.eprj3` 文件夹工程。仅对本工具生成且设计映射完整的工程做增量改版 | 任意第三方工程自动无损改版，其他兼容工程仅做有限只读审查 |
| 板型与器件 | 两层铜、矩形板框、顶面安装，使用核验过的直插件、DIP、排针和排母 | 多层、异形、高密度、双面贴装、板载贴片器件及未核验物料 |
| 电源与接口 | 外部稳压 3.3 V 或 5 V 单电源，优先 3.3 V。GPIO、低速 I²C、UART、SPI | 市电、高压、大电流、电池充放电、复杂电源转换、射频、高速、差分对和阻抗控制 |
| 交付 | 可编辑工程、采购 BOM、预算估算和制造文件 | 自动下单、实体打板、焊接或实物功能保证 |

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
import { parseProjectDirectory, restoreProjectDocumentStates } from "./dist/index.js";
const project = await parseProjectDirectory(process.argv[2]);
console.log(project.index.name);
for (const file of [...project.schematics, ...project.pcbs]) {
  console.log(file.filePath, {
    records: file.totalRecords,
    tombstones: file.tombstoneCount,
    documents: restoreProjectDocumentStates(file).documents.map(doc => ({
      key: doc.docKey, live: doc.liveRecords.size, types: doc.typeCounts,
    })),
  });
}
'@ | node --input-type=module - 'D:\EDA\Demo'
```

也可单独调用 `parseRecordLine(line, lineNumber = 1)` 或 `parseDocumentFile(content, filePath)`。解析器遇到非法记录会抛出异常，文件级错误包含路径和行号。详见[格式笔记](docs/eprj3-format-notes.md)。

文件记录总数包含墓碑，文档的 `liveRecords` 只含有效记录。库文档和设计文档分别统计，不能把所有文档中的器件数相加当作板上实例数。

各项目标和验证方式见[验收清单](TARGET_CHECKLIST.md)。项目采用 [MIT 许可证](LICENSE)。
