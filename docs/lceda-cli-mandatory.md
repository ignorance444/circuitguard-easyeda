# 嘉立创 CLI 强制使用规范

本规范仅适用于 `circuitguard-easyeda`（许愿画 PCB）及其子目录。不得修改全局配置或将规则推广到其他项目。

**凡涉及器件选型、立创 C 编号、符号引脚、封装焊盘、电气参数、数据手册链接、格式校验、ERC、网表同步、DRC 或 3D 快照，一律必须优先调用嘉立创 EDA 专业版官方 CLI。** 严禁 AI 凭记忆编造引脚、焊盘尺寸、封装名、料号、参数或链接。缺少证据时标注“未核验”，说明缺项并暂停依赖该数据的设计步骤。

## 标准调用链

默认使用 `D:\lceda-pro\lceda-pro.exe`，可通过当前进程的 `LCEDA_CLI_PATH` 覆盖。PowerShell 直接调用时标准输出（stdout）为空。下文命令仅表示参数顺序，必须通过 Node 的 `execFile` / `spawn` 或 Python 的 `subprocess.run(..., capture_output=True)` 传入参数数组并捕获输出，禁止拼接 shell 命令。

1. **探测环境。** 运行 `doctor`，结合 `--help` 核对版本、`connected`、`versionMatch` 和所需命令。可离线使用 `doc api`、`doc external`、`doc format` 查阅本机文档，例如 `lceda-pro doc api LIB_Device batchSearchDevices`。升级自检见[兼容性说明](lceda-compatibility.md)。
2. **隔离会话。** 查库用 `open --headless true` 新建空白会话。记录返回的 `sessionId`，核对会话身份和无头状态，通过 `invoke --session <sessionId> --code <代码>` 执行下表调用并检查实际返回值。不得复用或操作用户可见窗口。
3. **筛选器件。** 用 `batchSearchDevices` 按词检索，已知 C 编号时用 `getByLcscIds` 精确查询。批量检索的候选 `d` 不含 `libraryUuid`。默认检索系统库时，先用 `await eda.lib_LibrariesList.getSystemLibraryUuid()` 取得库 UUID，其他库须另行核实。逐一调用 `const dev = await eda.lib_Device.get(d.uuid, libraryUuid)`，核对完整型号、厂商、C 编号及关联项。禁止默认采用首条命中。
4. **核对几何与资料。** 从 `dev.association` 分别取得符号和封装的 UUID 及所属库，调用 `lib_Symbol.getGeometry` 和 `lib_Footprint.getGeometry`。按编号核对引脚与焊盘映射，保留同号的每个实体焊盘。再检查 `dev.property.otherProperty` 中的电气参数及 `dev.property.otherProperty.Datasheet`，记录来源和待核验项。
5. **建板与格式校验。** 仅用已核验数据在独立工作副本建板。对 PCB 和原理图文件分别执行 `format validate --file <文件路径>`。检查进程退出码、JSON 顶层 `ok`、`value.ok`、`value.summary` 和 `value.problems`。空输出、无效 JSON 或仅顶层成功均不能判为格式通过。
6. **在副本验收。** 用 `open --path <临时副本路径> --headless true` 打开独立工程副本。通过 `invoke` 核对并激活每页原理图，逐页执行 ERC `await eda.sch_Drc.check(true, false, true)`。切换并核对目标 PCB，执行网表同步 `await eda.pcb_Document.importChanges(undefined, true)`，确认返回 `true` 并回读 PCB 图元和网表，核对预期位号及引脚网络。再次确认当前 PCB 后执行 DRC `await eda.pcb_Drc.check(true, true, true)`。需要 3D 快照时，通过官方 CLI 截取该 PCB 的 3D 预览并检查图像有效性。
7. **报告与清理。** 分别报告格式校验、各页 ERC、同步和 DRC 的返回结果及未解决问题，未执行的项目注明原因。成功、失败或异常退出时均须在 `finally` 中逐一对本次创建且已核实身份的会话执行 `session close --session <sessionId> --destroy`，核实销毁结果。

## 官方 API 与字段

下表按本机 `doc api` 标注参数类型，`?` 表示可选。均为异步调用，使用 `await`，先检查返回对象是否存在，再读取字段。

| 用途 | 官方 API | 核对要点 |
| --- | --- | --- |
| 批量选型 | `eda.lib_Device.batchSearchDevices(options: ILIB_DeviceBatchSearchOptions)` | CLI 推荐，v4.1.103 起提供。传入 `{ uid?: string, queries: ILIB_DeviceBatchSearchQuery[] }`，每项为 `{ wd: string, limit?: number, offset?: number }`。最多 100 个词，支持 `2R2`、`10 uF` 等单位归一化。按 `group.wd` 取候选，命中总数看 `group.total`，无命中的词不返回分组。 |
| 按 C 编号查询 | `eda.lib_Device.getByLcscIds(lcscIds: string, libraryUuid?: string, allowMultiMatch?: T)` | 每次传一个 C 编号字符串，如 `'C8734'`。本机文档将第三参数标为泛型 `T`，设为 `true` 可返回同一编号的多个匹配。 |
| 器件详情 | `eda.lib_Device.get(deviceUuid: string, libraryUuid?: string)` | 获取完整器件属性、`association` 和 `property.otherProperty`。 |
| 系统库 | `eda.lib_LibrariesList.getSystemLibraryUuid()` | 无参数，返回字符串或 `undefined`。宿主实测为 `0819f05c4eef4c71ace90d822a990e87`。运行时查询，禁止将实测值写死为通用常量。 |
| 符号几何 | `eda.lib_Symbol.getGeometry(symbolUuid: string, libraryUuid: string, subPartName?: string)` | 多子部件符号省略第三参数时只取首个部件。读取 `pins`，坐标和长度单位为 **10 mil**。 |
| 封装几何 | `eda.lib_Footprint.getGeometry(footprintUuid: string, libraryUuid: string)` | 读取 `pads`，坐标和尺寸单位为 **mil**。 |
| 原理图 ERC | `eda.sch_Drc.check(strict: boolean, userInterface: boolean, includeVerboseError: false)` | 布尔模式下严格检查遇到警告也返回 `false`。第三参数传 `true` 时返回违规条目数组，按 `type` 区分错误和警告。 |
| 网表同步 | `eda.pcb_Document.importChanges(uuid?: string, force?: boolean)` | 省略 UUID 时使用同一 Board 关联的原理图。无头会话须设 `force` 为 `true` 以跳过确认并等待导入完成。 |
| PCB DRC | `eda.pcb_Drc.check(strict: boolean, userInterface: boolean, includeVerboseError: false)` | 第三参数为 `false` 时返回布尔值，传 `true` 时返回分组树，顶层数组长度为类别数。 |

两项 `check` 的三个参数均必填。表中是本机 `doc api` 的 `params` 所列布尔模式签名。第 6 步采用同一文档备注和示例中的详细模式（`includeVerboseError: true`）。第二参数 `userInterface` 控制是否显示检查窗口。

**几何查询的库标识不可省略。** `batchSearchDevices` 摘要中的 `d.symbol` 和 `d.footprint` 不含 `libraryUuid`。必须先查器件详情，再分别使用 `dev.association.symbol.libraryUuid` 和 `dev.association.footprint.libraryUuid`。只有确认关联项属于系统库时，才可回退到实时查询的系统库 UUID。缺参会报 `缺少必传参数 libraryUuid`。库归属不明或几何查询无结果时不得猜测。

- `pins` 字段包括 `pinId`、`pinNumber`、`pinName`、`x`、`y`、`rotation`、`side`、`length`、`direction`。
- `pads` 字段包括 `padId`、`padNumber`、`shape`、`type`、`plated`、`holeType`、`x`、`y`、`rotation`、`width`、`height`、`layerIds`、`bbox`、`holeDiameter`、`slotSize`。
- 保留原始单位。统一为 mil 时仅将符号的坐标和长度乘以 10，封装的坐标和尺寸保持原值。不得缩放旋转角度或用坐标重合推断引脚与焊盘的对应关系。

## 四款 MCU 宿主实测记录

下表来自 2026-12-27 宿主机 `JLCEDA Pro 4.1.140.8cc86230` 无头会话，测试后已关闭并销毁会话。命中数和首条结果仅反映当次查询，选型时须重新核对。

| 检索词 | 命中数 | 首条 C 编号 | 首条封装 | 首条 `Datasheet` |
| --- | ---: | --- | --- | --- |
| `ESP32-WROOM-32E` | 14 | `C2973652` | `WIFI-SMD_ESP32-WROOM-32E-A` | <https://item.szlcsc.com/datasheet/ESP32-WROOM-32E/3370750.html> |
| `ESP32-S3-WROOM-1` | 34 | `C9900163599` | `WIRELM-SMD_ESP32-S3-WROOM-1` | 空字符串 `""`，须继续遍历候选 |
| `STM32F103C8T6` | 9 | `C8734` | `LQFP-48_L7.0-W7.0-P0.50-LS9.0-BL` | <https://item.szlcsc.com/datasheet/STM32F103C8T6/9243.html> |
| `RP2040` | 12 | `C2961140` | `QFN-56_L7.0-W7.0-P0.40-TL-EP4.0` | <https://item.szlcsc.com/datasheet/RP2040/3349129.html> |

- `C2973652` 的符号为 `ESP32-WROOM-32E-N4`，实测 **39 个引脚、47 个焊盘**，其中散热地 `39` 对应多个焊盘。前 5 脚为 `1: GND`、`2: 3V3`、`3: EN`、`4: SENSOR_VP`、`5: SENSOR_VN`，其 `direction` 均为 `"Undefined"`。详情含 `3D Model` 和产品图 URL。
- `C9900163599` 的符号为 `ESP32-S3-WROOM-1`。首条链接为空不能推断其他候选也无手册。
- `C8734` 的厂商为 `ST(意法半导体)`，`otherProperty` 含 `CPU Core`、`CPU Maximum Speed`、`Program Storage Size`、`RAM Size`、`Voltage - Supply` 等电气参数。

## 诚实边界与离线降级

- **数据手册与电气方向。** 实测 `doc api --search datasheet` 返回 0 条，该版本官方 CLI 没有专门的数据手册 PDF 下载或解析接口。`Datasheet` 多为立创商城 `szlcsc.com` 详情页 URL。获取链接不能证明已读手册。空值须继续核对同型号候选，禁止挪用其他料号的链接。`direction` 为 `"Undefined"` 时电气方向未知，须按对应型号的手册核验。
- **接口与离线限制。** 上述 `lib_Device`、`lib_Symbol`、`lib_Footprint` 检索接口均标注为 `visibility: beta`。全离线时 `batchSearchDevices` 抛出 `UNSUPPORTED`，`getByLcscIds` 必须传入可用的 `libraryUuid`，且私有化环境暂不支持该接口。查库失败时保留本地解析、BOM 和网表预检，报告原因及未核验项，恢复后重新查库。不得以模拟数据、逻辑网络图、格式校验或自检代替工程验收。
- **工程安全。** 原始比赛工程 `D:\立创ai工具热身赛\LaserTimer-555-V1` 仅可读取、解析和只读格式校验。打开工程、写入、同步、ERC、DRC 和保存一律在独立临时副本上完成。不得修改 `D:\立创ai工具热身赛\video-shoot`，不得关闭或销毁其他会话。

## 下一阶段接入路线

1. 在 `studioChat` 识别到 ESP32、STM32 或 RP2040 需求时，复用现有 CLI 封装执行查库链。逐个候选展示完整型号、C 编号、封装、数据手册链接及缺项，型号有歧义时先确认具体变体。
2. 按选定料号保存可追溯的核验记录，包含器件、符号、封装及各自库的 UUID、带单位的几何、引脚到焊盘的映射、电气参数和手册依据。保留同号多焊盘，关键引脚或电气约束未核实时继续阻止自动建板。
3. 由 `eprj3Toolkit` 在解析设计和建板前校验记录与选定料号的一致性，仅将通过核验的器件用于生成原理图和 PCB。生成后执行上述格式校验与副本验收，将各项结果回传 `studioChat`。本节为后续计划，当前不代表已接入。
