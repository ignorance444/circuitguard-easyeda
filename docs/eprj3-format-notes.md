# 嘉立创 EDA 文件夹工程格式笔记

以下目录结构、行格式和样例统计来自对 [easyeda/easyeda-eprj3-format](https://github.com/easyeda/easyeda-eprj3-format) 官方样例的核实记录。样例数字用于回归对照，当前解析器尚未在本仓库复测这些文件。

## 工程索引和源码

```text
<ProjectName>.eprj3
sch/<Schematic>/<Sheet>.esch2
pcb/<PCB>.epcb2
panel/<Panel>.epan2
```

根目录的 `.eprj3` 是标准 JSON，含 `name`、`format: "folder"`，以及 `profile` 下的 `boards`、`schematics`、`sheets`、`pcbs` 和 `panels`。原理图目录还可见 `.ecfg` 和 `.evar` 文件。

Day 1 解析器要求根目录有且仅有一个 `.eprj3` 索引，保留索引内容，递归读取 `sch` 下的 `.esch2` 和 `pcb` 下的 `.epcb2`。缺少对应目录时返回空数组。暂不扫描拼板及配置文件。

## 记录边界

**官方 README 的文字描述称“没有特殊分隔符”，实际样例的 `.esch2` 和 `.epcb2` 行中存在明确的 `||...|` 分隔。** `.esch2`、`.epcb2`、`.epan2` 采用双段 JSON 记录，直接对普通记录整行调用 `JSON.parse` 会失败。

```text
{"type":"DOCHEAD"}||{"docType":"SCH_PAGE","uuid":"..."}|
{"type":"ATTR","ticket":34,"id":"e536"}|||
```

- 普通记录为 `<headerJSON>||<payloadJSON>|`。头部给出 `type`，还可能包含 `ticket`、`id`。解析时在 JSON 字符串之外寻找首个 `||`，再去掉行尾的一个 `|`，分别解码两段。字段值中的 `|` 和 `||` 原样保留。
- 删除记录为 `<headerJSON>|||`。中间没有载荷，解析结果为 `isTombstone: true`、`payload: null`。显式写入 `null` 仍有 JSON 载荷，`isTombstone` 为 `false`。
- 解析器也接受省略末尾 `|` 的输入。文件级解析忽略空白行，`lineNumber` 按原文件从 1 计数，`rawLine` 保留不含换行符的原文。非法记录会中止解析并报告位置。

## 内嵌文档与网络

一个源码文件可同时收纳库文档和设计文档。每条非墓碑 `DOCHEAD` 开始一段，载荷中的 `docType` 与 `uuid` 标识文档类型和身份。解析器把段头计入该段，首个段头之前的记录保留在 `preamble`。文件的 `totalRecords` 和 `typeCounts` 均包含段头和墓碑，`tombstoneCount` 单独统计删除记录。

PCB 中的 `PAD_NET` 表示焊盘与网络的关联。后续审查换封装或改网时，需要结合 `PAD_NET` 和 `NET` 核对焊盘归属。当前只保留记录并按类型计数，尚未还原最终连接关系。

## 官方样例对照

| 文件 | 行数 | 墓碑 | 内嵌文档数 | 出现的文档类型 |
| --- | ---: | ---: | ---: | --- |
| `P1.esch2` | 399 | 9 | 16 | `SYMBOL`、`FOOTPRINT`、`DEVICE`、`SCH_PAGE` |
| `PCB1.epcb2` | 565 | 129 | 10 | `SYMBOL`、`FOOTPRINT`、`DEVICE`、`PCB` |

- `P1.esch2` 主要记录类型包括 `DOCHEAD`、`META`、`ATTR`、`COMPONENT`、`PIN`、`PAD`、`NET`、`WIRE`、`LINE`、`PART`、`ELE_PLACEHOLDER`。
- `PCB1.epcb2` 主要记录类型包括 `COMPONENT`、`NET`、`PAD_NET`、`ATTR`、`PRIMITIVE`、`RULE`、`POUR`。

对照时应区分物理行数和非空记录数。若文件含空白行，`totalRecords` 会比物理行数少。
