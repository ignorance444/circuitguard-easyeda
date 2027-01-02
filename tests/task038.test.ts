import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import * as compat from "../src/cli/cliCompat.ts";
import * as checks from "../src/cli/drcRunner.ts";
import type { LibraryDevice, lookupDevicesViaCli } from "../src/cli/libraryLookup.ts";
import { studioChat } from "../src/agent/studioChat.ts";
import { inspectProject } from "../src/semantic/inspectBoard.ts";
import { currentBoard, parseBoardMods } from "../src/toolkit/boardMods.ts";
import { buildProject } from "../src/toolkit/eprj3Toolkit.ts";
import { mcuStarter } from "../src/toolkit/mcuStarterBuilder.ts";
import { standardIds, standardConnections } from "../src/toolkit/standardPower.ts";
import fixture from "./fixtures/task036.json";
import micro from "./fixtures/task038-C2688802.json";

afterEach(()=>vi.restoreAllMocks());
it("改板意图按目标接口、尺寸、开关和预设合并，提问不触发写入",()=>{
  for (const s of ["把 Type-C 换成 Micro-USB","micro usb","安卓口","老式安卓","5针母座","五针","随便整一个 5 针就行"])
    expect(parseBoardMods(s)).toEqual({usbConnector:"micro-usb"});
  for (const s of ["Micro USB 换回 Type-C","typec","C口"])
    expect(parseBoardMods(s)).toEqual({usbConnector:"type-c"});
  expect(parseBoardMods("改成 90x60，加上电源指示灯，不要TVS")).toEqual({boardMm:{width:90,height:60},powerLed:true,tvs:false});
  expect(parseBoardMods("板子大一点 100*60，去掉电源灯，加上 TVS")).toEqual({boardMm:{width:100,height:60},powerLed:false,tvs:true});
  expect(parseBoardMods("80×55mm").boardMm).toEqual({width:80,height:55});
  expect(parseBoardMods("换成 ESP32-WROOM-32E").chipId).toBe("C2973652");
  expect(parseBoardMods("改成 STM32").chipId).toBe("C8734");
  expect(parseBoardMods("换 ME6211")).toEqual({regulator:"ME6211"});
  expect(parseBoardMods("优化散热，增加散热过孔并铺地铜")).toEqual({cooling:true});
  expect(parseBoardMods("不要铺地铜")).toEqual({});
  expect(parseBoardMods("不用增加散热过孔")).toEqual({});
  expect(parseBoardMods("板子名叫 Lab_01")).toEqual({name:"Lab_01"});
  for (const s of ["能否换成安卓口？","不要改成 Type-C","换个5针排母","怎么去掉电源灯","不要换成安卓口","板子改成蓝色"])
    expect(parseBoardMods(s)).toEqual({});
});

it("标志、状态点、文字选择和中文原生菜单",async()=>{
  const [app,css,main]=await Promise.all(["public/app.js","public/styles.css","electron/main.ts"].map(f=>readFile(f,"utf8")));
  expect(app).not.toContain("M12 2 21 5.5V12");
  expect(app).toContain('icon("logo")');
  expect(css).not.toMatch(/\.dot[^{]*\{[^}]*(?:box-shadow|animation|filter:)/);
  expect(css).toMatch(/\.dot \{ width: 6px; height: 6px/);
  expect(css).toMatch(/\.message, \.markdown, \.lookup-details, .*\.prop-panel[^{]*\{ user-select: text/);
  expect(main).toContain('webContents.on("context-menu"');
  for (const label of ["剪切","复制","粘贴","全选"]) expect(main).toContain('label: "'+label+'"');
});

// 官方 4.1.140 实测记录用于离线回归。生成、布线、工程回读和本地检查均走真实实现。
const devices=fixture.map(({metadata,pins,pads})=>({
  ...metadata,
  symbol:{unit:"10mil",pins:pins.map(([pinNumber,pinName,direction,x,y,length,rotation])=>
    ({pinNumber,pinName,direction,x,y,length,rotation}))},
  footprint:{unit:"mil",pads:pads.map(([padNumber,x,y,width,height,rotation,shape,layerIds,holeDiameter,holeType,slotSize,polygon])=>
    ({padNumber,x,y,width,height,rotation,shape,layerIds,holeDiameter,holeType,slotSize,polygon,plated:true}))},
})) as LibraryDevice[];
devices.push(micro as LibraryDevice);
const get=(id:string)=>devices.find(d=>d.supplierId===id)!;
const chip=get("C3013945"),board={width:3150,height:1969,layers:2};
const extras=standardIds.map(get);

it("关闭电源灯与 TVS 不移除主控滤波，缺定位孔拒绝换口",()=>{
  const ids=standardConnections(chip,extras,board,{tvs:false,powerLed:false}).map(c=>c.id);
  expect(ids).toContain("C_MCU");
  for(const id of ["R_PWR","LED_PWR","D1"]) expect(ids).not.toContain(id);
  expect(()=>standardConnections(chip,[...extras,{...get("C2688802"),mountingHoles:[]}],board,
    {usbConnector:"micro-usb"})).toThrow("定位孔");
});

it("ESP32-S3 从旧版 design.json 连续换口和改板框，回读独立工程及属性",async()=>{
  vi.spyOn(compat,"probeCliCapabilities").mockResolvedValue({connected:false} as compat.CliCapabilities);
  vi.spyOn(checks,"runFormatAudit").mockRejectedValue(Error("离线回归"));
  const root=await mkdtemp(resolve(".task038-"));
  const lookup:typeof lookupDevicesViaCli=async (ids,opts)=>({status:"ok",items:ids.map(get),
    companions:opts?.companions?.map(get),queriedAt:"fixture"});
  const chat=(text:string,projectDir:string)=>studioChat({text,projectDir,outputRoot:root},false,
    new AbortController().signal,vi.fn(),undefined,undefined,undefined,lookup);
  try {
    const original=await buildProject(mcuStarter(chip,board,extras),undefined,root);
    const index=join(original.projectDir,"MCU_C3013945.eprj3");
    const before=await readFile(index,"utf8");
    const dirs=new Set([original.projectDir]);
    let dir=index;
    for (const request of ["换成 Micro-USB","随便整一个 5 针就行","板子改成 90x60"]) {
      const r=await chat(request,dir);
      if (!("projectDir" in r)) throw Error(r.answer);
      expect(r.mode).toBe("draft");
      expect(r.answer).toMatch(/不满意继续说。$/);
      expect(r.answer).not.toMatch(/选项|方案|[?？]/);
      expect(dirs.has(r.projectDir)).toBe(false);
      dirs.add(dir=r.projectDir);
      const pcb=await inspectProject(join(dir,"MCU_C3013945.eprj3"));
      const refs=pcb.components.map(c=>c.designator);
      expect(refs).not.toContain("R_CC1");
      expect(refs).not.toContain("R_CC2");
      for (const ref of ["U1","U_REG","LED_PWR","D1","C_IN1","C_OUT2","J_IO","SW_RST","SW_BOOT"]) expect(refs).toContain(ref);
      const usb=pcb.components.find(c=>c.designator==="USB1")!;
      expect(usb.properties).toMatchObject({key:{supplierId:"C2688802",manufacturerId:micro.manufacturerId},
        more:{datasheet:micro.datasheetUrl,description:expect.stringContaining("Micro-B")},basic:{footprintName:micro.footprintTitle}});
      const pads=pcb.pads.filter(p=>p.componentId===usb.id);
      expect(pads).toHaveLength(9);
      expect(Object.fromEntries(pads.map(p=>[p.padNumber,p.net || "NC"]))).toEqual({
        1:"+5V",2:"USB_DN",3:"USB_DP",4:"NC",5:"GND",6:"GND",7:"GND",8:"GND",9:"GND"});
      // 4.1.140 copperThickness1oz：量两层线段到 USB1 圆形定位孔的边缘净距（mil）。
      expect(usb.angle).toBe(270);
      expect(pcb.traces.length).toBeGreaterThan(0);
      for (const [dx,dy,r] of micro.mountingHoles) {
        const gaps=pcb.traces.map(({startX,startY,endX,endY,width})=>{
          const x=usb.x!+dy!-startX!, y=usb.y!-dx!-startY!;
          const u=endX!-startX!, v=endY!-startY!;
          const t=Math.max(0,Math.min(1,(x*u+y*v)/(u*u+v*v)));
          return Math.hypot(x-t*u,y-t*v)-r!-width!/2;
        });
        expect(Math.min(...gaps)).toBeGreaterThanOrEqual(11.811);
      }
      if (request.includes("90")) {
        expect(pcb.estimatedBoardMm?.width).toBeCloseTo(90,1);
        expect(pcb.estimatedBoardMm?.height).toBeCloseTo(60,1);
      }
    }
    expect(await currentBoard({},["助手 已保存到 `"+dir+"`"])).toMatchObject({usbConnector:"micro-usb",boardMm:{width:90,height:60}});
    expect(await currentBoard({mcuSpec:{chipId:"C3013945",powerLed:false}},[])).toMatchObject({powerLed:false});
    expect(await readFile(index,"utf8")).toBe(before);
    expect((await inspectProject(index)).components.map(c=>c.designator)).toContain("R_CC1");
    expect((await chat("板框改成 50x35",dir)).answer).toContain("未改动");
  } finally {await rm(root,{recursive:true,force:true});}
},120000);
