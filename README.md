# CircuitGuard Studio · 许愿画 PCB

**一句话造板，改需求不改坏**

**AI Agent 赛道 · 许愿式硬件开发**　#嘉立创EDA AI生态热身赛

CircuitGuard 面向教学、创客和手焊原型开发。目标是让用户用中文描述需求，生成可编辑的嘉立创 EDA 工程，再按追加需求局部改版，保护已经锁定的器件、板框和网络。

例如，先要求“做一块 3.3 V 的 GPIO 实验板，带一个 LED”，再要求“加一个按键，保持排针位置不变”。如果新增器件必须挪动已锁定的排针，Agent 应说明冲突并停止改版。

## Day 1–3 当前进度

- **Day 1 已完成**　只读扫描 `.eprj3` 文件夹工程，解析 `sch/**/*.esch2` 和 `pcb/**/*.epcb2`，按 `DOCHEAD` 分段，保留原行、行号和墓碑。
- **Day 2 已完成**　逐文档还原有效记录，识别复合 ID 和 `PAD_NET` 的三个身份字段。已用六个官方样例[回归验证](docs/eprj3-format-notes.md)。
- **Day 3**　提取 PCB 器件和焊盘，按网络汇总逻辑端点，封装专业版官方 CLI。本机沙箱外已实测连接、格式校验和临时副本无头打开与销毁。
- **Studio**　支持中文需求解析、单 PCB 工程透视、格式校验、临时副本检查、跨版本语义比较和未核验器件清单。尚未实现工程生成、自动改版或制造导出。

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
npm run app
```

在浏览器访问 [http://127.0.0.1:4173](http://127.0.0.1:4173)。PowerShell 中可用 `$env:PORT=4174` 临时切换端口。工作台只监听本机，不依赖 CDN。停止服务按 Ctrl+C。

1. **许愿台**　选择范例或输入需求，查看 WishSpec。未提供电压、铜层和封装时采用 3.3 V、双层和直插。关键词规则只做初筛，未命中红线不代表设计可用。
2. **工程透视**　选择本机示例、.epro2 单文件、.eprj3 索引或工程目录。多 PCB 工程默认显示第一块，可在工作台切换。图中按 mil 绘制矩形板框、直线、独立安装孔及简化焊盘，不含铺铜、曲线和完整封装外形。点击网络高亮，滚轮缩放，拖动平移。
3. **锁与 Diff**　读取基准版，自行勾选位号、安装孔或网络，再比较候选版。按位号匹配器件，比较网络端点和独立非镀通孔。坐标按源文件精度比较，微小舍入差也会触发锁。许愿台锁策略不自动套用。未比较走线、铺铜和成本。
4. **BOM 清单**　按载入路径重新读取 PCB，导出带来源的未核验 CSV，不补造采购料号。也可访问 `GET /api/project/export-bom?projectDir=<URL 编码的绝对目录>&format=json` 下载 JSON。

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

文件记录总数包含墓碑，文档的 `liveRecords` 只含有效记录。按单个 PCB 设计文档构图，传入同一文件的内嵌文档可补齐未分配网络的封装焊盘。

```js
import { extractComponents, extractPadNets, buildNetGraph } from "./dist/index.js";
// 沿用上例的 project 和 restoreProjectDocumentStates。
for (const file of project.pcbs) {
  const { documents } = restoreProjectDocumentStates(file);
  for (const board of documents.filter(doc => doc.docType === "PCB")) {
    const graph = buildNetGraph(extractComponents(board), extractPadNets(board, documents));
    console.log(board.docKey, graph.summary, graph.singleEndedNets);
  }
}
```

`graph.nets` 按网络名列出器件 ID、位号和焊盘号。`unconnectedPads` 包含无网络的独立孔，`orphanPads` 单列找不到器件的引用。LaserTimer-555-V1 回归得到 35 个器件、81 个有网络的器件焊盘、19 个网络，另有 4 个无网络独立孔。逻辑端点不能证明铜线连通。

## 官方 CLI

升级后运行 `npm.cmd run cli:check`，详见[兼容性与自检](docs/lceda-compatibility.md)。以下为历史验收记录。

本机专业版 `4.1.128` 沙箱外实测，`doctor` 返回 `connected: true`、`bridgeVersion: "4.1.128.eafc08c8"`，耗时 15 ms。V1 的只读格式校验结果如下。

| 文件 | 官方格式问题 |
| --- | --- |
| PCB1.epcb2（444 ms） | 5 条 SCHEMA_REQUIRED，1 条 REF_UNVERIFIABLE |
| P1.esch2 | 12 条 SCHEMA_REQUIRED（strikeout），REF_DANGLING、COMPANION_MISSING、REF_UNVERIFIABLE 各 1 条 |

历史导出字段缺失和引用问题属于格式检查。临时副本已实测无头打开并销毁会话。读取 PCB 图元或执行 DRC 前，必须对目标文档依次调用 `openDocument(pcb.uuid)`、`waitForDocumentReady(tabId)`、`activateDocument(tabId)`。工作台的副本检查分别报告原理图 ERC、网表同步和 PCB DRC，结束时销毁会话并清理副本。打开成功或格式结果均不能替代实际电气检查，检查报错或网表同步失败时不能认定通过。

默认调用 `D:\lceda-pro\lceda-pro.exe`，可在当前进程用 `LCEDA_CLI_PATH` 指定其他路径。构建后可在 PowerShell 用 Node 捕获只读结果。

```powershell
node --input-type=module -e "import {doctor,formatValidate} from './dist/index.js'; console.log(await doctor()); for (const f of process.argv.slice(1)) console.log(await formatValidate(f))" 'D:\EDA\Demo\pcb\PCB1.epcb2' 'D:\EDA\Demo\sch\Schematic1\P1.esch2'
```

通过 `(await doctor()).value.connected` 查看连接状态。格式校验失败会抛出 `LcedaCliError`，可查看 `code` 和 `details`。仅在临时副本上使用 `openProject`、`invokeCode` 和 `closeSession`，检查调用返回值并在结束时关闭自己创建的会话。详见[项目规则](AGENTS.md)和[开源参考与许可边界](docs/open-source-references.md)。

各项目标和验证方式见[验收清单](TARGET_CHECKLIST.md)。项目采用 [MIT 许可证](LICENSE)。
