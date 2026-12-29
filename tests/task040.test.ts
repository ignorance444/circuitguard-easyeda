import { afterEach, expect, it, vi } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { EventEmitter, once } from "node:events";
import { PassThrough, Readable } from "node:stream";
import http from "node:http";
import { extractUrls, fetchReferencePages, parseHtml } from "../src/agent/webFetcher.ts";
import { askCodex, validateImages } from "../src/agent/codexBridge.ts";
import { studioChat } from "../src/agent/studioChat.ts";
import { createAppServer } from "../src/server/appServer.ts";
import { runQualityReview } from "../src/toolkit/qualityReview.ts";
import { chatHistory } from "../public/chatHistory.js";
import type { LibraryDevice } from "../src/cli/libraryLookup.ts";
import * as checks from "../src/cli/drcRunner.ts";
import * as compat from "../src/cli/cliCompat.ts";
import fixture from "./fixtures/task036.json";

const mocks=vi.hoisted(()=>({spawn:vi.fn(),lookup:vi.fn()}));
vi.mock("node:dns/promises",()=>({lookup:mocks.lookup}));
vi.mock("node:child_process",async importOriginal=>{
  const real=await importOriginal<typeof import("node:child_process")>();
  const probe=Object.assign((...args:unknown[])=>Reflect.apply(real.execFile,null,args),{
    [Symbol.for("nodejs.util.promisify.custom")]:(file:string,...args:unknown[])=>file==="test-codex" ?
      Promise.resolve({stdout:"codex-cli 1.0"}) : Reflect.apply(real.execFile[Symbol.for("nodejs.util.promisify.custom")],null,[file,...args]),
  });
  return {...real,execFile:probe,spawn:(file:string,...args:unknown[])=>file==="test-codex" ?
    mocks.spawn(...args) : Reflect.apply(real.spawn,null,[file,...args])};
});

afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();vi.clearAllMocks();});

it.each(["http://127.0.0.1","http://localhost","http://192.168.1.1","http://169.254.169.254",
  "http://10.1.2.3","http://172.31.0.1","http://0.0.0.0","http://2130706433","http://[::1]",
  "http://[fc00::1]","http://[fe80::2]","http://[::ffff:7f00:1]","file:///etc/passwd","https://user:secret@example.org"])
  ("读取前拦截 %s",async url=>{
    const [p]=await fetchReferencePages([url]);
    expect(p).toMatchObject({ok:false,text:"",error:expect.any(String)});
    expect(JSON.stringify(p)).not.toContain("secret");
    expect(mocks.lookup).not.toHaveBeenCalled();
  });

it("拒绝混合 DNS，连接固定到已验证 IP，逐跳重查 DNS",async()=>{
  const pub={address:"93.184.216.34",family:4}, local={address:"10.0.0.1",family:4};
  mocks.lookup.mockResolvedValueOnce([pub,local]).mockResolvedValueOnce([pub]).mockResolvedValueOnce([local]);
  const get=vi.spyOn(http,"get").mockImplementation(((opts:unknown,cb:Function)=>{
    expect(opts).toMatchObject({hostname:pub.address,headers:{Host:"example.org"},agent:false});
    cb({statusCode:302,headers:{location:"http://redirect.example.org/"},destroy:vi.fn()});
    return new EventEmitter();
  }) as typeof http.get);
  for (let i=0;i<2;i++) expect((await fetchReferencePages(["http://example.org"]))[0]).toMatchObject({ok:false,error:"DNS 返回非公网地址"});
  expect(get).toHaveBeenCalledOnce();
  expect(mocks.lookup).toHaveBeenCalledTimes(3);
});

it("提取和清洗资料，仅跟进两个同源硬件页面",async()=>{
  const url="http://example.org/";
  expect(extractUrls(url+"，"+url+" https://a.com https://b.com https://c.com")).toEqual([url,"https://a.com","https://b.com"]);
  const html='<title>PCB &amp; IC</title><main><style>noise</style><!--noise--><script>noise</script>'+
    '<svg>noise</svg><noscript>noise</noscript><h1>标题</h1><h2>规格</h2><h3>型号</h3><p>正文</p>'+
    '<a href="/hw">硬件</a><a href="/pinout">图</a><a href="/schematic">原理图</a><a href="http://other.com">引脚</a></main>';
  const result=parseHtml(html,url);
  expect(result.title).toBe("PCB & IC");
  expect(result.text).toMatch(/标题\s+规格\s+型号\s+正文/);
  expect(result.text).not.toContain("noise");
  expect(result.links).toEqual(["hw","pinout","schematic"].map(x=>url+x));
  mocks.lookup.mockResolvedValue([{address:"93.184.216.34",family:4}]);
  const get=vi.spyOn(http,"get").mockImplementation(((_,cb:Function)=>{
    cb(Object.assign(Readable.from([Buffer.from(html+" ".repeat(300))]),{headers:{"content-type":"text/html"},statusCode:200}));
    return new EventEmitter();
  }) as typeof http.get);
  expect(await fetchReferencePages([url])).toHaveLength(3);
  expect(get).toHaveBeenCalledTimes(3);
  expect(parseHtml("文".repeat(13000),url).text.length).toBe(12000);
});

const png={name:"../test.png",mime:"image/png",dataBase64:"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aX9kAAAAASUVORK5CYII="};
it("图片限制和历史占位",()=>{
  for (const bad of [[{...png,mime:"image/svg+xml"}],[{...png,mime:"image/webp"}],[{...png,dataBase64:"AAAA"}],
    [{...png,dataBase64:"a".repeat(8*1024*1024+4)}],Array(5).fill(png),{}])
    expect(()=>validateImages(bad)).toThrow(/图片/);
  const history=chatHistory([]);
  history.append("看图",true,false,{images:[png]});
  expect(history.entries[0].messages[0].imageCount).toBe(1);
  expect(JSON.stringify(history.entries)).not.toMatch(/base64|iVBOR|test\.png/i);
});

it.each([0,1])("模型使用 high 与实际临时 PNG，退出码 %i 时回收目录",async code=>{
  vi.stubEnv("CODEX_CLI_PATH","test-codex");
  let path="";
  mocks.spawn.mockImplementationOnce((args:string[])=>{
    expect(args.slice(args.indexOf("--effort"),args.indexOf("--effort")+2)).toEqual(["--effort","high"]);
    path=args[args.indexOf("-i")+1]!;
    expect(readFileSync(path).toString("base64")).toBe(png.dataBase64);
    const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()});
    child.stdin.once("finish",()=>{
      child.stdout.end('{"type":"item.completed","item":{"type":"agent_message","text":"芯片"}}\n{"type":"turn.completed","usage":{"input_tokens":112,"output_tokens":3}}');
      child.emit("close",code);
    });
    return child;
  });
  const r=await askCodex("图片",{images:[png]});
  expect(r).toMatchObject(code?{mode:"offline"}:{mode:"gpt",usage:{input_tokens:112,output_tokens:3}});
  expect(existsSync(dirname(path))).toBe(false);
});

it("两个路由均在 SSE 开始前拒绝无效附件",async()=>{
  const server=createAppServer().listen(0,"127.0.0.1");
  try {
    await once(server,"listening");
    const addr=server.address();
    if (!addr || typeof addr==="string") throw Error();
    for (const path of ["chat/stream","project/build-from-wish"]) {
      const r=await fetch("http://127.0.0.1:"+addr.port+"/api/"+path,{method:"POST",
        headers:{"content-type":"application/json"},body:JSON.stringify({text:"检查",images:[{...png,mime:"image/jpeg"}]})});
      expect(r.status).toBe(400);
      expect(await r.text()).toContain("MIME");
    }
  } finally {server.close();}
});

// CLI 实测记录离线重建，官方副本状态须保留为未执行。
it("ESP32-S3 真实工程回读、线宽、热耗、去耦及 DFM，超电流改判风险",async()=>{
  const devices=fixture.map(({metadata,pins,pads})=>({
    ...metadata,symbol:{unit:"10mil",pins:pins.map(([pinNumber,pinName,direction,x,y,length,rotation])=>
      ({pinNumber,pinName,direction,x,y,length,rotation}))},
    footprint:{unit:"mil",pads:pads.map(([padNumber,x,y,width,height,rotation,shape,layerIds,holeDiameter,holeType,slotSize,polygon])=>
      ({padNumber,x,y,width,height,rotation,shape,layerIds,holeDiameter,holeType,slotSize,polygon,plated:true}))},
  })) as LibraryDevice[];
  const get=(id:string)=>devices.find(d=>d.supplierId===id)!;
  vi.spyOn(compat,"probeCliCapabilities").mockResolvedValue({connected:false,hint:"测试离线"} as compat.CliCapabilities);
  vi.spyOn(checks,"runFormatAudit").mockRejectedValue(Error("测试离线"));
  const outputRoot=await mkdtemp(resolve(".task040-board-"));
  try {
    const r=await studioChat({text:"生成这版：ESP32-S3-WROOM-1U-N16R2 初版",outputRoot},false,new AbortController().signal,vi.fn(),
      undefined,undefined,undefined,async(_,opts)=>({status:"ok",items:[get("C3013945")],
        companions:opts?.companions?.map(get),queriedAt:"fixture"}));
    expect(r,r.answer).toMatchObject({mode:"draft",audit:{ok:true},officialError:"测试离线"});
    if (!("qualityReview" in r) || !r.qualityReview) throw Error("缺少审查");
    const q=r.qualityReview;
    expect(q.groups.filter(g=>g.method.includes("MIT")).map(g=>g.source)).toEqual([
      "easyeda/easyeda-eprj3-skill","hyl64/jlcmcp","daishuge/pcb-skill","aklofas/kicad-happy"]);
    const report=JSON.stringify(q);
    for(const s of ["IPC-2221","+5V 线宽","+3V3 线宽","最窄 12 mil","0.85 W","4.26 mm","4 槽焊盘","阻焊桥","Undefined","待人工复核"])
      expect(report).toContain(s);
    expect(q.groups.at(-1)?.items.find(i=>i.title==="ERC")?.status).toBe("unknown");
    const risk=await runQualityReview(r.projectDir,{currents:{"+5V":2}});
    expect(risk.groups[1]?.items.find(i=>i.title==="+5V 线宽")?.status).toBe("fail");
  }finally{await rm(outputRoot,{recursive:true,force:true});}
},60000);
