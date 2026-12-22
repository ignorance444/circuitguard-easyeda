# 嘉立创 EDA 文件夹工程格式笔记

Day 2 已用本仓库构建产物只读回归 [easyeda/easyeda-eprj3-format](https://github.com/easyeda/easyeda-eprj3-format) 的 `example/eprj3-example`，覆盖五个原理图文件和一个 PCB 文件。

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

## 官方样例回归

用 `parseProjectDirectory` 读取工程，再逐文件调用 `restoreProjectDocumentStates`。记录总数按非空记录计，含段头和墓碑。有效记录数为各文档 `liveRecords.size` 之和，含内嵌库文档。六个文件的 `preamble` 均为空。

| 文件 | 记录总数 | 墓碑 | 内嵌文档数 | 有效记录 | 出现的文档类型 |
| --- | ---: | ---: | ---: | ---: | --- |
| `P1.esch2` | 399 | 9 | 16 | 390 | `SYMBOL`、`FOOTPRINT`、`DEVICE`、`SCH_PAGE` |
| `P2.esch2` | 399 | 9 | 16 | 390 | `SYMBOL`、`FOOTPRINT`、`DEVICE`、`SCH_PAGE` |
| `P3.esch2` | 399 | 9 | 16 | 390 | `SYMBOL`、`FOOTPRINT`、`DEVICE`、`SCH_PAGE` |
| `Simulide1.esch2` | 227 | 5 | 5 | 222 | `SYMBOL`、`DEVICE`、`SIMULATION` |
| `NGspice1.esch2` | 229 | 5 | 5 | 224 | `SYMBOL`、`DEVICE`、`SIMULATION` |
| `PCB1.epcb2` | 565 | 129 | 10 | 436 | `SYMBOL`、`FOOTPRINT`、`DEVICE`、`PCB` |

- `P1.esch2` 主要记录类型包括 `DOCHEAD`、`META`、`ATTR`、`COMPONENT`、`PIN`、`PAD`、`NET`、`WIRE`、`LINE`、`PART`、`ELE_PLACEHOLDER`。
- `PCB1.epcb2` 主要记录类型包括 `COMPONENT`、`NET`、`PAD_NET`、`ATTR`、`PRIMITIVE`、`RULE`、`POUR`。

## PCB 实例与焊盘网络

`PCB1.epcb2` 的 `PCB` 文档中共有 24 条有效 `PAD_NET`，均能解析出三个字符串字段。第 357 行原文如下。

```text
{"type":"PAD_NET","ticket":1129,"id":"[\"PAD_NET\",\"af904f310668056e\",\"2\",\"e15\"]"}||{"partitionId":"","padNet":"VCC","padLen":null,"propagationDelay":null,"attrsMap":{}}|
```

解析记录头后，`id` 仍是字符串。对数组字符串再解码一次，保留嵌套层次和空字符串。

| 行号 | 类型 | 解码后的 ID | 含义 |
| --- | --- | --- | --- |
| 354 | `NET` | `["NET",""]` | 墓碑，第二项为空字符串 |
| 357 | `PAD_NET` | `["PAD_NET","af904f310668056e","2","e15"]` | 依次为类型、`componentId`、`padNumber`、`padElementId`，载荷中的 `padNet` 为 `VCC` |
| 429 | `RULE_SELECTOR` | `["RULE_SELECTOR",["NET",""]]` | 墓碑，第二项是嵌套的网络 ID 数组 |

第 359 行的 `COMPONENT` 使用标量 ID `af904f310668056e`，与上面 `PAD_NET` 的第二项一致。实例记录在焊盘网络记录之后出现。下列字段摘自该实例的载荷。

```json
{
  "layerId": 1,
  "x": 288.8892,
  "y": 267.7908,
  "angle": 90,
  "locked": false,
  "attrs": {
    "DeviceName": "{\"name\":\"UMK105CG181JV-F\",\"source\":\"\",\"uuid\":\"7cf31eb62fb61f0f\"}",
    "Unique ID": "gge4"
  },
  "pinSwapInfo": {
    "af904f310668056ee15": { "pinClass": "", "differentialPairClass": "" },
    "af904f310668056ee16": { "pinClass": "", "differentialPairClass": "" }
  }
}
```

`attrs.DeviceName` 是 JSON 字符串，需再次解码才能取得 `name` 和 `uuid`。关联这条焊盘记录时使用实例头的 `id`，不能用 `attrs["Unique ID"]` 或器件的 `uuid` 替代。网络声明本身无法证明铜线已连通。

## 文档内还原规则

- 六个文件的 68 个内嵌文档逐段检查均为 `dupIds = 0`（只统计有 ID 的记录）。不同文档可能复用 ID，因此每段单独建立 Map。文档键优先取 `${docType}:${uuid}`，缺失时用 `index:${docIndex}`。非空前置段独立使用 `index:-1`。
- `buildScopedKey` 组合记录类型、身份种类和规范化 ID。数字转字符串，数组解析后重新序列化，解析失败保留原字符串。无 ID 的 `DOCHEAD` 等按类型作为单例，不与普通 ID 共用键。
- 默认 `stream-order` 按记录流后写覆盖。可选 `ticket` 按票号升序，缺失值先处理，同值保持流顺序。官方样例没有文档内重复键，**客户端增量保存时的覆盖顺序仍需更多样本核实**。
- 墓碑删除对应有效记录并记入 `tombstones`，后续同键写入可恢复。未知类型原样保留。状态的 `typeCounts` 仅统计有效记录，`duplicatesResolved` 统计同键首次出现后的记录次数，含删除和重加。
