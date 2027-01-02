import { setTimeout as delay } from "node:timers/promises";
import { probeCliCapabilities } from "./cliCompat.ts";
import { closeSession, invokeCode, openBareHeadless } from "./lcedaCli.ts";

const unsafe = /[\p{Cc}\p{Cf}\p{Extended_Pictographic}\p{Regional_Indicator}\p{Emoji_Modifier}\uFE0F\u20E3\u2028\u2029]/gu;
const clean = (value:string) => value.replace(unsafe,"").trim();

export function detectChipQueries(text:string):string[] {
  const words = new Set<string>();
  const pattern = /(?<![A-Z0-9])(?:ESP[- ]?32(?:[- ]?[SCHP]\d+)?(?:-[A-Z0-9]+)*|STM[- ]?32[A-Z0-9-]*|RP[- ]?2040|C\d{4,})(?![A-Z0-9])/g;
  for (const [word] of text.normalize("NFKC").toUpperCase().matchAll(pattern)) {
    const query = word.replace(/^(ESP|STM|RP)[ -]/,"$1").replace(/^ESP32 ?([SCHP]\d+)/,"ESP32-$1");
    if (query.length <= 80) words.add(query);
    if (words.size === 3) break;
  }
  return [...words];
}

type Pin = {pinNumber:string; pinName:string; direction:string; x:number; y:number; length:number; rotation:number};
type Pad = {padNumber:string; x:number; y:number; width:number; height:number; rotation:number; shape:string; layerIds:number[];
  holeDiameter?:number; holeType?:string; slotSize?:{width:number;length:number}; plated?:boolean; polygon?:(number|string)[]};
type Candidate = {
  query:string; total:number; rank:number; uuid:string; libraryUuid:string; displayTitle:string;
  supplierId:string; manufacturer:string; manufacturerId:string; symbolTitle:string; footprintTitle:string;
  symbolUuid:string; symbolLibraryUuid:string; footprintUuid:string; footprintLibraryUuid:string;
  datasheetUrl:string; has3DModel:boolean; model3D?:string; supplier?:string; electricalParams:Record<string,string>;
  attributes?:Record<string,string>;
  mountingHoles?:[number,number,number][]; // 封装局部坐标 x、y、半径，mil
  pins:Pin[] | null; pads:Pad[] | null;
};
type Group = {query:string; total:number; devices:Candidate[]; skippedCount?:number; partialErrors?:number};

export function datasheet(value:string) {
  if (!/^https?:\/\//i.test(value) || /[\s<>"\\]/.test(value) || clean(value)!==value) return "";
  try {
    const url = new URL(value);
    if (url.username || url.password) return "";
    return url.href.replaceAll("(","%28").replaceAll(")","%29");
  } catch { return ""; }
}

function summarize(raw:Candidate) {
  const {pins,pads,...device}:Candidate = JSON.parse(JSON.stringify(raw), (key,value) =>
    typeof value!=="string" ? value : key==="datasheetUrl" ? datasheet(value) : clean(value));
  const numbers = new Set(pads?.map(p=>p.padNumber).filter(Boolean));
  return {...device, datasheetMissing:!device.datasheetUrl,
    pinCount:pins?.length ?? null, padCount:pads?.length ?? null, uniquePadNumbers:pads ? numbers.size : null,
    undefinedDirectionPinCount:pins?.filter(p=>!p.direction || p.direction==="Undefined").length ?? null,
    samplePins:(pins ?? []).slice(0,10).map(({pinNumber,pinName,direction})=>({pinNumber,pinName,direction})),
    unmappedPinNumbers:pads && pins ? pins.filter(p=>!numbers.has(p.pinNumber)).map(p=>p.pinNumber) : null,
    symbol:{unit:"10mil" as const,pins}, footprint:{unit:"mil" as const,pads}};
}

export interface LibraryResult {
  status:"ok"|"offline";
  reason?:string;
  items:ReturnType<typeof summarize>[];
  companions?:LibraryDevice[];
  queriedAt:string;
  groups?:{query:string; total:number}[];
  skippedCount?:number;
  partialErrors?:number;
}
export type LibraryDevice = LibraryResult["items"][number];

function completeness(d:LibraryDevice) {
  return [d.pinCount,d.padCount,d.manufacturer,d.manufacturerId,d.symbolTitle,d.footprintTitle,
    d.has3DModel,...Object.values(d.electricalParams)].filter(Boolean).length;
}

const emptyJson = /Unexpected end of JSON input|Failed to execute ['"]json['"]|INVALID_JSON|empty (?:JSON|response)|JSON 空响应/i;
const network = /failed to fetch|fetch failed|network|ECONNRESET|EAI_AGAIN|网络/i;
const commandSpaceMissing = /\bcommand-space-missing\b/i;
const permanent = /UNSUPPORTED|全离线|缺少必传参数|INVALID_ARGUMENT|销毁|AbortError|ABORT_ERR|取消/i;
const errorDetail = (error:unknown)=>String((error as {code?:string})?.code ?? "")+" "+String(error);

// 单次 invoke 内逐个核实候选。只有 JSON 字面量来自请求，绝不执行库文本。
function lookupCode(words:string[],limit:number) {
  return `
const words = ${JSON.stringify(words)}, limit = ${limit};
const permanent = ${permanent};
const detail = e => (e?.code || "")+" "+(e?.message || String(e));
async function withRetry(fn, retries = 2) {
  for (let i=0;;i++) {
    try { return await fn(); }
    catch (e) {
      const msg = detail(e);
      if (i>=retries || permanent.test(msg) || !(${emptyJson}.test(msg) || ${network}.test(msg) ||
          /timeout|timed out|超时|系统库尚未就绪/i.test(msg))) throw e;
      await new Promise(resolve=>setTimeout(resolve,i===0 ? 350 : 800));
    }
  }
}
const sysUuid = await withRetry(async()=>{
  const uuid = await eda.lib_LibrariesList?.getSystemLibraryUuid?.();
  if (!uuid || typeof uuid!=="string") throw Error("系统库尚未就绪");
  return uuid;
});
const queries = words.filter(w=>!/^C\\d{4,}$/.test(w)).map(wd=>({wd,limit}));
async function search(queries) {
  const groups = await eda.lib_Device.batchSearchDevices({queries});
  if (!Array.isArray(groups)) throw Error("器件库检索结果无效");
  return groups;
}
let groups = [], batchError;
if (queries.length) {
  try { groups = await withRetry(()=>search(queries)); }
  catch (e) { batchError = e; }
}
const output = [];
let firstError;
function record(row,e) {
  row.partialErrors++;
  firstError ??= e;
}
const title = obj => obj?.displayTitle || obj?.name || obj?.title || "";
async function geometry(api, ref, summary, key, row) {
  // 器件属于系统库并不能证明关联项也属于系统库。
  const uuid = ref?.uuid;
  const libraryUuid = ref?.libraryUuid || (uuid && summary?.uuid===uuid && summary.libraryUuid===sysUuid ? sysUuid : "");
  let name = title(ref) || (summary?.uuid===uuid ? title(summary) : "");
  if (!uuid || !libraryUuid) return {uuid:uuid||"",libraryUuid,name,data:null};
  let geom;
  try {
    geom = await withRetry(()=>api.getGeometry(uuid,libraryUuid));
    if (!name && typeof api.get==="function") name = title(await api.get(uuid,libraryUuid));
  } catch (e) { record(row,e); }
  return {uuid,libraryUuid,name,data:Array.isArray(geom?.[key]) ? geom[key] : null};
}
for (const query of words) {
  const exact = /^C\\d{4,}$/.test(query);
  const devices = [], row = {query,total:0,devices,skippedCount:0,partialErrors:0};
  output.push(row);
  let group;
  try {
    if (exact) {
      const hit = await withRetry(()=>eda.lib_Device.getByLcscIds(query,sysUuid,false));
      group = {total:hit?1:0, devices:hit?[hit]:[]};
    } else {
      if (batchError && (queries.length===1 || permanent.test(detail(batchError)))) throw batchError;
      const results = batchError ? await search([{wd:query,limit}]) : groups;
      group = results.find(g=>g?.wd?.toUpperCase()===query);
    }
    if (group && !Array.isArray(group.devices)) throw Error("器件库候选列表无效");
  } catch (e) { record(row,e); continue; }
  if (!group) continue;
  const total = row.total = group.total ?? 0;
  for (const [index,d] of group.devices.slice(0,limit).entries()) {
    if (!d?.uuid) continue;
    const libraryUuid = d.libraryUuid || sysUuid;
    let dev;
    try { dev = await withRetry(()=>eda.lib_Device.get(d.uuid,libraryUuid)); }
    catch (e) { row.skippedCount++; record(row,e); continue; }
    if (!dev || dev.uuid && dev.uuid!==d.uuid || dev.libraryUuid && dev.libraryUuid!==libraryUuid) continue;
    const p = dev.property || {}, other = p.otherProperty || {};
    const supplierId = p.supplierId || other["Supplier Part"] || "";
    if (exact && supplierId!==query) continue;
    // 两份只读几何各自校验关联库和 UUID，避免符号、封装串行等待。
    const [sym,fp]=await Promise.all([
      geometry(eda.lib_Symbol,dev.association?.symbol,d.symbol,"pins",row),
      geometry(eda.lib_Footprint,dev.association?.footprint,d.footprint,"pads",row)
    ]);
    // getGeometry 对合并焊盘只返回外包框。按图元 ID 和焊盘号取回同一封装的实际轮廓。
    if (supplierId==="C165948" && fp.data?.some(p=>p.shape==="POLYGON")) {
      try {
        const source = await withRetry(()=>eda.lib_Footprint.getDocumentSource(fp.uuid,fp.libraryUuid));
        for (const line of source.split("\\n")) {
          const [head,body] = line.split("||");
          if (!body || !head.includes('"PAD"')) continue;
          const {id,type} = JSON.parse(head);
          if (type!=="PAD") continue;
          const p = JSON.parse(body.trim().replace(/\\|$/,""));
          const pad = fp.data.find(a=>a.padId===id && a.padNumber===p.num && a.shape==="POLYGON");
          if (pad && p.defaultPad?.padType==="POLYGON") pad.polygon=p.defaultPad.path;
        }
      } catch (e) { record(row,e); }
    }
    // getGeometry 的 pads 不含非金属化定位孔，取同一封装多层圆形 FILL。
    const mountingHoles=[];
    if (supplierId==="C2688802" && fp.data) {
      try {
        const source=await withRetry(()=>eda.lib_Footprint.getDocumentSource(fp.uuid,fp.libraryUuid));
        for (const line of source.split("\\n")) {
          const [head,body]=line.split("||");
          if (!body || JSON.parse(head).type!=="FILL") continue;
          const p=JSON.parse(body.trim().replace(/\\|$/,""));
          if (p.layerId===12 && p.path?.[0]==="CIRCLE") mountingHoles.push(p.path.slice(1));
        }
      } catch (e) { record(row,e); }
    }
    const electricalParams = {};
    for (const k of ["Voltage - Supply","CPU Core","CPU Maximum Speed","Program Storage Size","RAM Size","Number of I/O"]) {
      if (other[k]!=null && other[k]!=="") electricalParams[k]=String(other[k]);
    }
    const attributes={};
    for (const key of ["Value","Description","LCSC Part Name","Supplier Footprint","JLCPCB Part Class","Add into BOM","3D Model","3D Model Transform"])
      if (typeof other[key]==="string" && other[key]) attributes[key]=other[key];
    devices.push({query,total,rank:index+1,uuid:d.uuid,libraryUuid,displayTitle:title(dev)||title(d)||p.name||"",attributes,
      supplierId,manufacturer:p.manufacturer||other.Manufacturer||"", manufacturerId:p.manufacturerId||other["Manufacturer Part"]||"",
      symbolTitle:sym.name,footprintTitle:fp.name,symbolUuid:sym.uuid,symbolLibraryUuid:sym.libraryUuid,
      footprintUuid:fp.uuid,footprintLibraryUuid:fp.libraryUuid,
      datasheetUrl:typeof other.Datasheet==="string"?other.Datasheet:"",
      supplier:p.supplier || other.Supplier || "",
      model3D:title(dev.association?.model3D) || other["3D Model Title"] ||
        (typeof other["3D Model"]==="string" && !/^[a-f0-9]{16,32}$/i.test(other["3D Model"]) ? other["3D Model"] : ""),
      has3DModel:!!(other["3D Model"] || dev.association?.model3D?.uuid || d.model3DUuid),
      electricalParams,...(mountingHoles.length?{mountingHoles}:{}),pins:sym.data,pads:fp.data});
  }
}
if (firstError && !output.some(row=>row.devices.length)) throw Error(detail(firstError));
return output;`;
}

const cache = new Map<string,{expires:number; result:LibraryResult}>();
type LookupOptions = {limit?:number; signal?:AbortSignal; forceRefresh?:boolean; companions?:string[]};

async function querySession(words:string[], limit:number, signal?:AbortSignal) {
  // 打开和销毁不可被请求中断，避免取消时丢失新会话的身份。
  const {value} = await openBareHeadless();
  const sid = value?.sessionId;
  if (typeof sid!=="string" || !/^[\w-]+$/.test(sid) || value.headless===false || ("path" in value && value.path))
    throw Error("未获得隔离的空白无头会话");
  try {
    // 4.1.140 一次查询主控和全部配套件会超过 invoke 超时。复用同一会话，按原顺序分批。
    const groups:Group[]=[];
    for (let i=0;i<words.length;i+=3) {
      signal?.throwIfAborted();
      const batch=words.slice(i,i+3);
      const response=await invokeCode(sid,lookupCode(batch,limit),batch.length>1 ? 100000 : 45000,signal);
      if (!Array.isArray(response.value) || response.value.length!==batch.length) throw Error("查库返回结构无效");
      groups.push(...response.value);
    }
    return groups;
  } finally {
    const {value:closed} = await closeSession(sid,{destroy:true}).catch(()=>{throw Error("查库无头会话销毁失败");});
    if (!closed || typeof closed!=="object" || !("sessionId" in closed) || closed.sessionId!==sid ||
        !("status" in closed) || closed.status!=="closed") throw Error("未能确认查库无头会话已销毁");
  }
}

export async function lookupDevicesViaCli(queries:string[], options:LookupOptions={}):Promise<LibraryResult> {
  const {signal,forceRefresh} = options;
  const offline = (reason:string):LibraryResult => ({status:"offline",reason:clean(reason),items:[],queriedAt:new Date().toISOString()});
  try {
    signal?.throwIfAborted();
    const cli = await probeCliCapabilities();
    signal?.throwIfAborted();
    if (cli.status==="timeout") return offline("嘉立创 CLI 探测超时");
    if (!cli.connected || cli.status!=="ok") return offline(cli.hint || "嘉立创 CLI 未连接");
    const words = [...new Set(queries.map(q=>clean(q.normalize("NFKC")).toUpperCase()).filter(Boolean))].slice(0,3);
    if (!words.length || words.some(w=>w.length>80)) return offline("检索词为空或过长");
    const limit = Math.min(5,Math.max(1,Math.trunc(options.limit ?? 3) || 3));
    const companions=[...new Set(options.companions)];
    if (companions.length>16 || companions.some(id=>!/^C\d{4,}$/.test(id))) return offline("配套器件编号无效");
    const key = JSON.stringify([cli.version,words,limit,companions]);
    const hit = cache.get(key);
    if (!forceRefresh && hit && hit.expires>Date.now()) return structuredClone(hit.result);
    cache.delete(key);
    let groups:Group[];
    const all=[...words,...companions];
    try { groups = await querySession(all,limit,signal); }
    catch (error) {
      const detail = errorDetail(error);
      if (signal?.aborted || permanent.test(detail) ||
          !(emptyJson.test(detail) || network.test(detail) || commandSpaceMissing.test(detail))) throw error;
      await delay(500,undefined,{signal});
      signal?.throwIfAborted();
      groups = await querySession(all,limit,signal);
    }
    signal?.throwIfAborted();
    const extras=groups.splice(words.length);
    const unique = new Map<string,LibraryDevice>();
    for (const d of groups.flatMap(g=>g.devices.map(summarize))) {
      const key = d.supplierId.toUpperCase() || d.libraryUuid+":"+d.uuid;
      const prev = unique.get(key);
      if (!prev || (prev.datasheetMissing!==d.datasheetMissing ? prev.datasheetMissing : completeness(d)>completeness(prev)))
        unique.set(key,d);
    }
    const items = [...unique.values()].sort((a,b)=>Number(a.datasheetMissing)-Number(b.datasheetMissing));
    const result:LibraryResult = {status:"ok",items,queriedAt:new Date().toISOString(),
      ...(companions.length ? {companions:extras.flatMap(g=>g.devices.map(summarize))} : {}),
      groups:groups.map(({query,total})=>({query:clean(query),total}))};
    const partialErrors = groups.reduce((sum,g)=>sum+(g.partialErrors ?? 0),0);
    if (partialErrors) return {...result,partialErrors,skippedCount:groups.reduce((sum,g)=>sum+(g.skippedCount ?? 0),0)};
    if (cache.size>=24) cache.delete(cache.keys().next().value!);
    cache.set(key,{expires:Date.now()+600_000,result:structuredClone(result)});
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const detail = errorDetail(error);
    if (/销毁/.test(message)) return offline(message);
    if (signal?.aborted) return offline("查库已取消");
    if (/UNSUPPORTED|全离线/i.test(detail)) return offline("全离线不支持查库，或当前环境不支持该接口");
    if (commandSpaceMissing.test(detail)) return offline("嘉立创无头会话的命令空间尚未就绪，重试后仍无法查库。请稍后再试。");
    if (emptyJson.test(detail)) return offline("嘉立创器件库服务暂时返回空响应，已自动重试仍未成功。请稍后再试，或直接指定具体 C 编号。");
    if (/TIMEOUT|timed out|超时/i.test(detail)) return offline("嘉立创 CLI 查库超时");
    if (network.test(detail)) return offline("嘉立创器件库网络连接失败，请稍后重试");
    return offline("嘉立创 CLI 查库失败，"+message.slice(0,200));
  }
}

export function formatLibraryReport(result:LibraryResult) {
  if (result.status==="offline") return "嘉立创器件库未能核验。"+(result.reason || "CLI 未连接");
  const groups = result.groups ?? [...new Map(result.items.map(d=>[d.query,d])).values()];
  const lines = ["嘉立创 CLI 查库结果"];
  for (const {query,total} of groups) {
    const items = result.items.filter(d=>d.query===query);
    if (total && !items.length && result.items.length) continue;
    if (!items.some(d=>d.supplierId===query))
      lines.push("**"+query+"** 命中 "+total+" 条"+(items.length ? "" : total ? "，未取得可核验的详情" : "，请核对检索词"));
    for (const d of items) {
      const title = d.manufacturerId || d.displayTitle || "型号未提供";
      const sheet = d.datasheetUrl ? "[数据手册]("+d.datasheetUrl+")" : "数据手册未提供";
      lines.push("- **"+title+"** · "+(d.supplierId || "C 编号未提供")+" · "+(d.footprintTitle || "封装未核验")+
        " · "+(d.pinCount===null ? "引脚未核验" : d.pinCount+" 个引脚")+" / "+
        (d.padCount===null ? "焊盘未核验" : d.padCount+" 个焊盘")+" · "+sheet);
    }
    lines.push("");
  }
  if (!result.items.length) lines.push("未找到可核验的器件，不能据此确定引脚或封装。");
  else {
    if (result.items.some(d=>d.undefinedDirectionPinCount))
      lines.push("部分引脚标为 direction: Undefined，电气方向须按对应手册核对。");
    lines.push("手册链接来自器件库，尚未阅读 PDF。");
  }
  return lines.join("\n").trim();
}
