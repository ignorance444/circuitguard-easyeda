# CircuitGuard（许愿画 PCB）仓库规则

仅适用于本仓库及其子目录。不得修改全局配置，也不得将这些规则推广到其他项目。

## 工程保护与官方验收

- 严禁修改原始比赛工程 `D:\立创ai工具热身赛\LaserTimer-555-V1`。原件仅可读取、解析和执行只读格式校验。打开工程、写入、同步、DRC/ERC 和保存一律在独立临时副本上进行。
- 必须使用嘉立创 EDA 专业版官方 CLI，默认 `D:\lceda-pro\lceda-pro.exe`，环境变量 `LCEDA_CLI_PATH` 可覆盖。PowerShell 直接调用时 stdout 为空，必须通过 Node `execFile` / `spawn` 或 Python `subprocess.run(..., capture_output=True)` 传参数数组并捕获输出，禁止拼接 shell 命令。
- 用 `doctor` 探测环境，用 `format validate --file` 校验 PCB 和原理图。检查退出码、顶层 `ok`、校验结果 `value.ok` 和问题明细。
- 验收工程时用 `open --path ... --headless true` 无头打开或用 `--headless false` 可见打开。通过 `invoke` 核查实际文档和 API 返回值，在结束或异常时用 `session close --session ... --destroy` 清理自己创建的会话。
- 在副本上切换到正确文档，真实执行原理图 ERC、PCB 网表同步 `await eda.pcb_Document.importChanges(undefined, true)` 和 DRC `await eda.pcb_Drc.check(true, true, true)`。按本机 API 核对检查结果和未解决问题，分别报告。禁止仅凭文本拼接、mock、格式校验或逻辑网络图宣称工程通过。

## 开源复用

优先调研[成熟开源项目](docs/open-source-references.md)，核对具体版本及文件许可证。MIT / Apache-2.0 可参考并按需引入，保留署名、许可文本及适用的 NOTICE 和修改说明。严禁将 GPL-3.0 / AGPL-3.0 源码复制进本 MIT 仓库，只允许参考思路或通过独立进程调用外部工具。许可未确认时不引入源码。

## 嘉立创官方 CLI 强制使用规范

本项目后续所有设计与编码任务必须遵循[嘉立创 CLI 强制使用规范](docs/lceda-cli-mandatory.md)。器件选型、立创 C 编号、符号引脚、封装焊盘、电气参数、数据手册链接、格式校验、ERC、网表同步、DRC 和 3D 快照均须优先调用嘉立创 EDA 专业版官方 CLI。严禁 AI 凭记忆编造器件或工程数据，无法核验时必须明确标注。
