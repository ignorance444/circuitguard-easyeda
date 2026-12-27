import { relative } from "node:path";
import { createProjectCopy } from "./projectCopy.ts";
import { closeSession, invokeCode, listSessions, openProject } from "./lcedaCli.ts";
import type { EdaManager } from "./edaManager.ts";

// 4.1.140 的光追直接导出可能只有黑帧。仅截取指定 PCB 的官方 3D 预览标签。
const capture = `
const editor=eda.dmt_EditorControl;
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
let pcb;
for(let i=0;i<30&&!pcb;i++){
  const pcbs=await eda.dmt_Pcb.getAllPcbsInfo();
  pcb=target ? pcbs?.find(p=>p.uuid===target) : pcbs?.[0];
  if(!pcb) await wait(500);
}
if(!pcb?.uuid) throw Error("未找到目标 PCB");
const tab=await editor.openDocument(pcb.uuid);
if(!tab || !await editor.waitForDocumentReady(tab) || !await editor.activateDocument(tab))
  throw Error("PCB 未就绪");
const current=await eda.dmt_SelectControl.getCurrentDocumentInfo();
if(current?.uuid!==pcb.uuid || current.tabId!==tab) throw Error("PCB 文档不符");
const preview=await editor.openPcb3DPreview(tab);
if(!preview || preview===tab || !await editor.activateDocument(preview)) throw Error("无法打开 3D 预览");
for(let i=0;i<20;i++){
  await wait(1000);
  const info=await eda.pcb_3DPreview.getEngineInfo();
  if(!(info?.ptNum>0)) continue;
  const blob=await editor.getCurrentRenderedAreaImage(preview);
  if(!blob?.size || blob.type!=="image/png" || blob.size>8*1024*1024) throw Error("3D 图像无效");
  const bytes=new Uint8Array(await blob.arrayBuffer());
  let raw="";
  for(let j=0;j<bytes.length;j+=8192) raw+=String.fromCharCode(...bytes.subarray(j,j+8192));
  return btoa(raw);
}
throw Error("3D 画面未就绪");
`;

function checkedImage(data: unknown) {
  if (typeof data==="string" && data.length<12_000_000) {
    const bytes=Buffer.from(data,"base64");
    if (bytes.length>32 && bytes.length<=8*1024*1024 &&
        bytes.subarray(0,8).toString("hex")==="89504e470d0a1a0a" &&
        bytes.toString("ascii",12,16)==="IHDR" && bytes.readUInt32BE(16)>0 && bytes.readUInt32BE(20)>0 &&
        bytes.subarray(-8).toString("hex")==="49454e44ae426082" &&
        bytes.readUInt32BE(16)*bytes.readUInt32BE(20)<=32_000_000)
      return {image:"data:image/png;base64,"+bytes.toString("base64")};
  }
  throw new Error("嘉立创 EDA 未返回有效的 PNG。");
}

export async function renderEda(dir:string, uuid:string|undefined, manager?:EdaManager) {
  if (uuid!==undefined && !/^[\w-]{1,128}$/.test(uuid)) throw new Error("PCB 标识无效。");
  const copy=await createProjectCopy(dir);
  let session:string|undefined, confirmed=false;
  const owned=async (id:string)=>(await listSessions()).value.some(s=>s.sessionId===id &&
    s.headless===true && s.origin==="cli" && s.status!=="closed" && typeof s.path==="string" && !relative(copy.index,s.path));
  try {
    session=manager ? await manager.openHeadless(copy.index) : (await openProject(copy.index,{headless:true})).value.sessionId;
    if (!session || !await owned(session)) throw new Error("未确认独立无头副本会话。");
    confirmed=true;
    const code="const target="+JSON.stringify(uuid ?? "")+";"+capture;
    return checkedImage((await invokeCode(session,code,120000)).value);
  } finally {
    try {
      const id=session;
      if (id && (confirmed || await owned(id))) {
        const close=()=>manager ? manager.closeOwned(id) : closeSession(id,{destroy:true});
        try { await close(); }
        catch {
          // 某些版本关闭时 stdout 为空。只在仍为本次无头副本时重试销毁。
          if (await owned(id)) await close();
          else if (manager) await manager.closeOwned(id);
        }
      }
    } finally { await copy.cleanup(); }
  }
}
