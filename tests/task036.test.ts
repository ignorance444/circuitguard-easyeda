import { expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import * as cli from "../src/cli/lcedaCli.ts";
import * as compat from "../src/cli/cliCompat.ts";
import { lookupDevicesViaCli, type LibraryDevice } from "../src/cli/libraryLookup.ts";
import { inspectProject } from "../src/semantic/inspectBoard.ts";
import { buildProject, runLocalDrc, runNetlistAudit } from "../src/toolkit/eprj3Toolkit.ts";
import { popularBoards } from "../src/toolkit/popularBoards.ts";
import { presetStarter } from "../src/toolkit/mcuStarterBuilder.ts";
import { standardConnections, standardIds } from "../src/toolkit/standardPower.ts";
import fixture from "./fixtures/task036.json";

// 4.1.140 系统库实测，按 CLI 返回顺序压缩几何。离线回归与官方副本验收分开。
const devices = fixture.map(({metadata,pins,pads})=>({
  ...metadata,
  symbol:{unit:"10mil",pins:pins.map(([pinNumber,pinName,direction,x,y,length,rotation])=>
    ({pinNumber,pinName,direction,x,y,length,rotation}))},
  footprint:{unit:"mil",pads:pads.map(([padNumber,x,y,width,height,rotation,shape,layerIds,holeDiameter,holeType,slotSize,polygon])=>
    ({padNumber,x,y,width,height,rotation,shape,layerIds,holeDiameter,holeType,slotSize,polygon,plated:true}))},
})) as LibraryDevice[];
const get = (id:string)=>devices.find(d=>d.supplierId===id)!;
const extras = standardIds.map(get);
const board = {width:3150,height:1969,layers:2};

it("主控和配套件共用一个无头会话，分批返回仍保留料号顺序",async ()=>{
  const batches:string[][]=[];
  try {
    vi.spyOn(compat,"probeCliCapabilities").mockResolvedValue({status:"ok",connected:true} as compat.CliCapabilities);
    const open=vi.spyOn(cli,"openBareHeadless").mockResolvedValue({ok:true,value:{sessionId:"only",headless:true}});
    const close=vi.spyOn(cli,"closeSession").mockResolvedValue({ok:true,value:{sessionId:"only",status:"closed"}});
    vi.spyOn(cli,"invokeCode").mockImplementation(async (session,code)=>{
      expect(session).toBe("only");
      const words:string[]=JSON.parse(code.match(/const words = (\[.*?\]), limit =/)![1]!);
      batches.push(words);
      return {ok:true,value:words.map(query=>{
        const d=get(query);
        return {query,total:1,devices:[{...d,pins:d.symbol.pins,pads:d.footprint.pads}]};
      })};
    });
    const result=await lookupDevicesViaCli(["C3013945"],{companions:standardIds,forceRefresh:true});
    expect(result.items.map(d=>d.supplierId)).toEqual(["C3013945"]);
    expect(result.companions?.map(d=>d.supplierId)).toEqual(standardIds);
    expect(batches.map(b=>b.length)).toEqual([3,3,3,3]);
    expect(open).toHaveBeenCalledOnce();
    expect(close.mock.calls).toEqual([["only",{destroy:true}]]);
  }finally{vi.restoreAllMocks();}
});

it.each([["ESP32-S3","C3013945"],["STM32","C8734"]])("%s 推荐款的 Type-C 电源与调试网络", (family,id)=>{
  const card=popularBoards(family)[0]!;
  expect(card.chipQuery).toBe(id);
  expect(card.summary).toContain("Type-C 5V → AMS1117-3.3");
  const parts=standardConnections(get(id),extras,board);
  const part=(ref:string)=>parts.find(p=>p.id===ref)!;
  const pair=(ref:string,value:string,a:string,b:string)=>{
    expect(part(ref).value).toBe(value);
    expect(Object.values(part(ref).pins).sort()).toEqual([a,b].sort());
  };
  expect(part("USB1").device.supplierId).toBe("C165948");
  expect(part("USB1").pins).toMatchObject({
    A4B9:"+5V",B4A9:"+5V",A1B12:"GND",B1A12:"GND",1:"GND",2:"GND",3:"GND",4:"GND",
    A5:"CC1",B5:"CC2",A8:"NC",B8:"NC",
  });
  for(const cc of ["CC1","CC2"]) pair("R_"+cc,"5.1k",cc,"GND");
  expect(part("D1")).toMatchObject({value:"SMF5.0A",pins:{1:"+5V",2:"GND"}});
  expect(part("U_REG")).toMatchObject({value:"AMS1117-3.3",pins:{1:"GND",2:"+3V3",3:"+5V",4:"+3V3"}});
  for(const [side,net] of [["IN","+5V"],["OUT","+3V3"]] as const){
    pair("C_"+side+"1","10uF",net,"GND");
    pair("C_"+side+"2","100nF",net,"GND");
  }
  pair("R_PWR","1k","+3V3","PWR_A");
  expect(part("LED_PWR").pins).toEqual({1:"GND",2:"PWR_A"});
  const stm=id==="C8734", reset=stm?"NRST":"EN";
  pair("R_"+reset,"10k","+3V3",reset);
  pair("C_"+reset,"100nF",reset,"GND");
  expect(part("SW_RST").pins).toEqual({1:reset,2:reset,3:"GND",4:"GND"});
  if(stm){
    expect(part("U1").pins).toMatchObject({1:"+3V3",7:"NRST",8:"GND",9:"+3V3",23:"GND",24:"+3V3",
      34:"SWDIO",35:"GND",36:"+3V3",37:"SWCLK",44:"BOOT0",47:"GND",48:"+3V3"});
    pair("R_BOOT0","10k","BOOT0","GND");
    expect(part("J_SWD").pins).toEqual({1:"+3V3",2:"SWDIO",3:"SWCLK",4:"GND"});
    for(let i=1;i<=4;i++) pair("C_MCU"+i,"100nF","+3V3","GND");
  }else{
    expect(part("U1").pins).toMatchObject({2:"+3V3",3:"EN",13:"USB_DN",14:"USB_DP",27:"IO0",41:"GND"});
    expect(part("USB1").pins).toMatchObject({A6:"USB_DP",B6:"USB_DP",A7:"USB_DN",B7:"USB_DN"});
    pair("R_BOOT","10k","+3V3","IO0");
    pair("C_MCU","100nF","+3V3","GND");
    expect(part("SW_BOOT").pins).toEqual({1:"IO0",2:"IO0",3:"GND",4:"GND"});
    expect(Object.values(part("J_IO").pins)).toEqual(["IO4","IO5","IO6","IO7"]);
    expect(Object.values(part("J_PWR").pins)).toEqual(["+5V","+3V3","GND","GND"]);
    expect(Object.values(part("J_UART").pins)).toEqual(["+3V3","RXD0","TXD0","GND"]);
  }
});

it.each(["ESP32-S3","STM32"])("%s 文件回读保留槽孔、真实属性、焊盘与布线",async family=>{
  const card=popularBoards(family)[0]!, chip=get(card.chipQuery);
  const starter=presetStarter(card,chip,board,extras);
  const root=await mkdtemp(resolve(".task036-"));
  try {
    const {projectDir,file}=await buildProject(starter,undefined,root);
    expect((await runNetlistAudit(projectDir,file,undefined,root)).ok).toBe(true);
    expect(await runLocalDrc(projectDir,file)).toMatchObject({mode:"routed",errors:0});
    const pcb=await inspectProject(join(projectDir,"MCU_"+chip.supplierId+".eprj3"));
    expect(pcb.components).toHaveLength(starter.expected.length);
    for(const {id,device} of standardConnections(chip,extras,board)){
      const c=pcb.components.find(c=>c.designator===id)!;
      const pads=pcb.pads.filter(p=>p.componentId===c.id);
      expect(pads).toHaveLength(device.padCount!);
      if(id==="USB1"){
        expect(pads.filter(p=>p.holeType==="SLOT")).toHaveLength(4);
        expect(pads.filter(p=>p.polygon)).toHaveLength(4);
      }
      expect(c.properties.key.supplierId).toBe(device.supplierId);
      if(["U1","USB1","U_REG"].includes(id)){
        expect(c.properties).toMatchObject({
          key:{manufacturer:device.manufacturer,manufacturerId:device.manufacturerId},
          basic:{model3D:device.model3D,footprintName:device.footprintTitle},
          more:{datasheet:device.datasheetUrl},
        });
        expect(c.properties.more.datasheet).toMatch(/^https:\/\//);
        expect(c.properties.basic.model3D).toBeTruthy();
      }
    }
    const nets=new Set(pcb.traces.map(t=>t.netName));
    for(const net of starter.expected.flatMap(p=>Object.values(p.pins)))
      if(net!=="NC") expect(nets).toContain(net);
  }finally{await rm(root,{recursive:true,force:true});}
},30000);
