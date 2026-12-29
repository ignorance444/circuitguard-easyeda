# Third-party notices

## [easyeda/easyeda-eprj3-skill](https://github.com/easyeda/easyeda-eprj3-skill) · MIT

93c2598e19ca433f833a32ad727aaaf3543c37ac

任务 037 修改 scripts/build.js 和 scripts/lib/eprj3.js，支持功能框短虚线、标题对齐与水平短线端点标签，补齐 TEXT 的 strikeout 字段。scripts/lib/design.js 保留显式指定边界和说明的未配置分区。

任务 035 修改 scripts/build.js 和 scripts/lib/design.js 以写入核验后的器件属性，修改 scripts/lib/parts.js 和 scripts/lib/eprj3.js 以保留 CLI 焊盘形状。

任务 036 修改 scripts/build.js 和 scripts/lib/eprj3.js 以输出排针丝印和位号位置，修改 scripts/lib/parts.js 和 scripts/lib/eprj3.js 以保留槽孔尺寸和多边形焊盘。scripts/lib/drc.js 与 scripts/padcheck.js 按槽孔方向检查孔环和间距，scripts/lib/erc.js 识别带下划线的电容位号。

保留运行脚本、模板、文档、SKILL.md、包描述和许可证。scripts/lib/pcb-preamble.js 补充本机 CLI 所需的 preferenceConfig 与 display 字段。scripts/lib/eprj3.js 补全原理图 CANVAS，scripts/lib/frame-a4.js 移除无 BLOB 的图框图片引用。未集成上游测试、评估或配方库。

MIT License

Copyright (c) 2026 easyeda-eprj3-skill contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## [hyl64/jlcmcp](https://github.com/hyl64/jlcmcp) · MIT

5e53ddaa07e1763de6c1b17a82aafa2cb1476d4b

移植 src/calculators.ts，增加参数校验与单位转换。根据 src/codegen/generated.ts 整理只读及副本操作索引。

MIT License

Copyright (c) 2025

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## [daishuge/pcb-skill](https://github.com/daishuge/pcb-skill) · MIT

f94a2e9453aee1442a2965805b3e8f33a91c6a04

根据 skills/pcb/references 中的制造、机械和审查建议独立实现直插板检查。

MIT License

Copyright (c) 2026 daishuge

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## [aklofas/kicad-happy](https://github.com/aklofas/kicad-happy) · MIT

84dd153ff6bb4f9489d8d2d1876bdc94b338bda1

根据 skills/kicad/references/pcb-layout-analysis.md 整理去耦、极性及装配检查。

MIT License

Copyright (c) 2025 Andrew Klofas

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
