# 标准硬件模板

## 适用范围

默认 MCU 双层板采用 Type-C 5V → AMS1117-3.3 电源方案。明确要求直插供电的排母底板、555 闪灯和指示灯练习板保留各自的电源与装配条件。排母底板的排距、孔位和信号顺序须按所插核心板复核。模板的设计目标和实测状态分开记录，见[逐款验收](preset-official-audit.md)。

## 电源与接口

- USB1 作为 5 V 受电口。合并的 VBUS 脚同接 +5V，所有 GND 和屏蔽固定脚接地。CC1、CC2 各用一颗独立的 5.1 kΩ 电阻下拉。SBU 悬空。未配置 PD 协议或大电流协商。
- D1 靠近接口，阴极接 +5V，阳极接 GND。U_REG 的输入接 +5V，输出与散热片均接 +3V3。输入 C_IN1、C_IN2 与输出 C_OUT1、C_OUT2 各为 10 µF 并联 100 nF 到地。+3V3 经 R_PWR 1 kΩ 和 LED_PWR 到地，LED 阴极接地。
- EN 或 NRST 经 10 kΩ 上拉，100 nF 对地，与复位键并联。ESP 的 IO0 经 10 kΩ 上拉，BOOT 按下时接地。[星坤 TS-1187A 系列图纸](https://datasheet.lcsc.com/datasheet/pdf/5621ef042d771bef27054eac3743e7a8.pdf?productCode=C528026)顶视图中 A、B 常通，C、D 常通，按下时两组导通。该链接是系列图纸，须以目标料号的符号和焊盘复核端子，不能把其他 C 编号的手册写入属性。
- ESP32-S3 原生 USB 用 IO19 接 D−，IO20 接 D+。两种插入方向都要接通。模组就近放置 100 nF，排针引出电源、地及通用 IO。1U 需要外接天线。WROOM-32E 采用外部 3.3 V 串口下载，留出天线禁布区。
- STM32F103C8T6 将 VBAT、VDDA 和所有 VDD 接 +3V3，VSSA 和所有 VSS 接 GND。每组电源就近去耦。BOOT0 经 10 kΩ 下拉。SWD 从 1 脚起依次接 +3V3、PA13、PA14、GND。PC13 低电平点亮限流指示灯。使用内部 HSI 8 MHz，外部晶振另行核验。
- RP2040 的内核电源、外置 Flash、时钟及 USB 必须单独设计。不可将所有电源脚统一接 3.3 V，也不可把仅放置的主控视作可启动板。

## 料号与证据

下表为任务单提供的宿主 4.1.140 记录。构建前按[官方 CLI 规范](lceda-cli-mandatory.md)重新查询器件和两种几何，保留全部同号焊盘。手册入口取自同一器件的 `property.otherProperty.Datasheet`，空值记为未提供。手册链接、3D 模型名称与实物验证分别记录。

| 用途 | 立创编号 | 封装 | 符号脚 / 焊盘 |
| --- | --- | --- | --- |
| 韩荣 TYPE-C-31-M-12 | C165948 | USB-C_SMD-TYPE-C-31-M-12_1 | 16 / 16 |
| 永裕泰 AMS1117-3.3 | C2891839 | SOT-223-3_L6.5-W3.4-P2.30-LS7.0-BR | 4 / 4 |
| 固得沃克 SMF5.0A | C2980403 | SOD-123FL_L2.8-W1.7-LS3.6-RD | 2 / 2 |
| 厚声 5.1 kΩ | C23186 | R0603 | 2 / 2 |
| 厚声 10 kΩ | C25804 | R0603 | 2 / 2 |
| 厚声 1 kΩ | C21190 | R0603 | 2 / 2 |
| 村田 10 µF | C440198 | C0805 | 2 / 2 |
| 国巨 100 nF | C14663 | C0603 | 2 / 2 |
| 星坤 TS-1187A-A-I-B | C21262538 | SW-SMD_4P-L5.1-W5.1-P3.70-LS6.5-TL_H1.7 | 4 / 4 |
| 沁恒 CH340C，备选 | C84681 | SOP-16_L10.0-W3.9-P1.27-LS6.0-BL | 16 / 16 |
| 华邦 W25Q16JVSSIQ，备选 | C82317 | SOIC-8_L5.3-W5.3-P1.27-LS8.0-BL | 8 / 8 |

备选 ME6211C33M5G-N（C82942）必须重新校核电流、封装与引脚，不能直接替换 U_REG。投板前另查供电预算、稳压器温升和电容有效容量及 ESR、USB 差分阻抗和回流、连接器开槽与板边、天线净空、按键时序和实际下载启动。ERC 和 DRC 无法覆盖这些项目。

## 设计参考

- [Espressif ESP32-S3-DevKitC-1](https://docs.espressif.com/projects/esp-dev-kits/en/latest/esp32s3/esp32-s3-devkitc-1/user_guide.html)的供电、原生 USB、复位和下载分工，以及[乐鑫 PCB 布局指南](https://docs.espressif.com/projects/esp-hardware-design-guidelines/en/latest/esp32s3/pcb-layout-design.html)。
- [立创开源硬件平台星火计划 ESP32S3 开发板](https://oshwhub.com/18511895537/esp32s3-kai-fa-ban)的调试与扩展接口布局。该例使用 DC-DC，本项目 LDO 选型来自任务单。
- [Blue Pill 原理图](https://uglyduck.vajn.icu/STM32_Pills/BluePill_STM32F103.pdf)的 SWD、复位、启动与 PC13 指示，配合 [ST STM32F103x8/B 数据手册](https://www.st.com/resource/en/datasheet/stm32f103c8.pdf)检查复用和供电。
- [Raspberry Pi 官方 Hardware design with RP2040](https://datasheets.raspberrypi.com/rp2040/hardware-design-with-rp2040.pdf)的 Pico、电源域与外置存储参考。

只参考电路思路，未引入上述项目的源码、工程文件或图纸。
