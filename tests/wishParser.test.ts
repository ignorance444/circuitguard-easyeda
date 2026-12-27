import { expect, it } from "vitest";
import { parseWish } from "../src/index.ts";

it.each([
  ["3.3 V GPIO 实验板，60 × 40 mm，LED 和排针，固定安装孔", "GPIO", "LED", 3.3],
  ["5V I²C EEPROM 教学板，6cm × 4cm，禁止贴片，直插", "I²C", "EEPROM", 5],
  ["双层 UART SPI 原型板，60x40，带排母", "UART", "排母", 3.3],
] as const)("解析 %s", (text, module, device, voltage) => {
  const { spec, blocked } = parseWish(text);
  expect(blocked).toBe(false);
  expect(spec).toMatchObject({ voltage, layers: 2, packageType: "THT", boardMm: {width:60,height:40} });
  expect(spec.modules).toContain(module);
  expect(spec.devices).toContain(device);
});

it("识别文字和显式保护策略", () => {
  expect(parseWish("固定安装孔，保持排针位置不变，锁定 J1", {lockPower:true}).spec.locks)
    .toEqual({ holes:true, connectors:true, power:true, designators:["J1"] });
});

it.each(["", "四层", "3 层 PCB", "6层板", "贴片电容", "SMD", "QFN", "高压", "市电", "220V", "12伏",
  "大电流", "5A负载", "锂电池充放电", "充电器", "射频", "WiFi", "高速差分", "USB 3.0", "0x60 mm"])(
  "阻断 %s", text => {
    const result = parseWish(text, { layers:2, packageType:"THT" });
    expect(result.blocked).toBe(true);
    expect(result.reasons.join("")).toMatch(/[一-龥]/);
  });

it("选项和正文均不能覆盖安全红线，且默认支持贴片与混装", () => {
  expect(parseWish("双层 5V", {layers:4, voltage:12, packageType:"INVALID"}).reasons).toHaveLength(3);
  expect(parseWish("六层 DIP").spec).toMatchObject({layers:6, packageType:"DIP"});
  const smdRes = parseWish("双层 5V 0603 贴片 LED 限流板");
  expect(smdRes.blocked).toBe(false);
  expect(smdRes.spec.packageType).toBe("SMD");
  expect(smdRes.notes.join("")).toContain("贴片");
  const mixedRes = parseWish("双层 5V 贴片电阻加直插排针");
  expect(mixedRes.blocked).toBe(false);
  expect(mixedRes.spec.packageType).toBe("MIXED");
});
