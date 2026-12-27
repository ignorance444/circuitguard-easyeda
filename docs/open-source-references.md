# CircuitGuard 开源参考与许可边界

下表链接指向上游 GitHub 仓库，依据仓库说明和许可标识核对。引入前仍需核对具体版本及第三方文件。Day 3 未引入这些项目的源码或依赖。

## 官方生态

| 项目 | 本项目的用途 | 许可与边界 |
| --- | --- | --- |
| [easyeda/easyeda-cli-skill](https://github.com/easyeda/easyeda-cli-skill) | 查阅官方 CLI 参数、会话管理和 JSON 返回值 | Apache-2.0 |
| [easyeda/using-easyeda-cli-to-design-pcb-with-ai](https://github.com/easyeda/using-easyeda-cli-to-design-pcb-with-ai) | 对照官方端到端 CLI 工程示例与复现步骤 | 未确认许可，仅查阅 |
| [easyeda/easyeda-api-sdk](https://github.com/easyeda/easyeda-api-sdk) | 查阅专业版扩展 SDK 与示例 | Apache-2.0 |
| [easyeda/easyeda-api-skill](https://github.com/easyeda/easyeda-api-skill) | 查阅官方 API Skill | 未确认许可，仅查阅 |

## 用代码描述硬件

| 项目 | 参考方向 | 许可 |
| --- | --- | --- |
| [atopile/atopile](https://github.com/atopile/atopile) | 电路描述、复用与验证 | MIT |
| [tscircuit/tscircuit](https://github.com/tscircuit/tscircuit) | 用 TypeScript 和 React 表达电路 | MIT |
| [devbisme/skidl](https://github.com/devbisme/skidl) | 用 Python 描述器件和连接关系 | MIT |

本仓库允许按需复用 MIT 和 Apache-2.0 代码，保留署名、许可证及适用的 NOTICE 和修改说明。

## 只参考思路或独立进程调用

禁止将以下项目源码复制进本 MIT 仓库。

- [freerouting/freerouting](https://github.com/freerouting/freerouting)（GPL-3.0）提供 PCB 自动布线工具。
- [oaslananka/easyeda-mcp-pro](https://github.com/oaslananka/easyeda-mcp-pro)（项目自有源码为 AGPL-3.0-only）提供 EasyEDA Pro MCP 服务。

## 电路仿真与实时纠错参考

当前只通过独立进程探测本机 ngspice 版本。网表预检由本仓库实现，不包含上游源码、二进制、模型或 WASM。集成前须锁定版本并复核各文件、依赖和再分发条款。

| 可评估集成的项目 | 许可及参考方向 |
| --- | --- |
| [ngspice](https://ngspice.sourceforge.io/devel.html) | 主体为 Modified BSD 3-Clause，少数文件例外。参考 SPICE 批处理与模型接口 |
| [eelab-dev/eecircuit-engine](https://github.com/eelab-dev/eecircuit-engine) | MIT，参考 ngspice-WASM 的封装与执行 |
| [tscircuit/ngspice-spice-engine](https://github.com/tscircuit/ngspice-spice-engine) | MIT，参考 TypeScript 仿真接口 |

以下 GPL 项目严格隔离，仅参考思路或经独立进程调用，禁止复制源码进入本 MIT 仓库。

- [pfalstad/circuitjs1](https://github.com/pfalstad/circuitjs1)（GPLv2）可参考交互式反馈。
- [Xyce/Xyce](https://github.com/Xyce/Xyce)（GPLv3）可参考电路求解流程。
- [PySpice-org/PySpice](https://github.com/PySpice-org/PySpice/blob/master/setup.cfg)（GPLv3）可参考网表与仿真器衔接方式。
