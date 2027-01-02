import {canvasRenderer,camera} from "./canvas.js";
import {installRevisions} from "./revision.js";
import {autoDrcHint,projectChecks} from "./projectChecks.js";
import {pcbOrderSchema,readOrder,orderInfo} from "./config/pcbOrderSchema.js";
import {isBuildWish,parseWish,labs,labAction,parseLabEdit,parsePartEdit,parseSensorWish} from "./wish/wishParser.js";
const partIntent=text=>parseSensorWish(text) || parsePartEdit(text);
import {aiIndicator,cliIndicator,buildHint,progressSummary} from "./studioStatus.js";
import {chatHistory} from "./chatHistory.js";
import {escapeHtml as escape, renderMarkdown} from "./markdown.js";
import {createViewer, setLayerView, layerVisible, toggleFilter, objectNames, layerMarkup, filterMarkup, copperMarkup, propertyMarkup, setSilkColor} from "./viewer.js";
const $ = id => document.getElementById(id);
const desktop = window.circuitguard;
let outputRoot = await desktop?.getSaveDir();
function displaySaveDir(dir) {
  outputRoot = dir;
  for (const label of all("[data-save-dir]")) {
    label.title = dir;
    label.textContent = label.closest("#sidebar") ? dir.split(/[\\/]/).pop() : dir;
  }
}
function storageError() {
  $("storageError").textContent = "无法保存或读取本地对话，请检查存储空间和权限。";
}
let records;
try { records = desktop ? await desktop.getChats() : JSON.parse(localStorage.getItem("cg.chats") || "[]"); }
catch { storageError(); }
const chats = chatHistory(records);
const icons = {
  photo:"M3 4H21V20H3ZM3 17L9 11L14 16L17 13L21 17M15 8H16V9H15Z",
  logo: "M2 2H22V9H18V6H6V18H18V15H10V10H15V12H22V22H2Z",
  gear: "M10 3h4l.8 2.4 2 .9 2.4-1 2 3.4-1.9 1.9v2.8l1.9 1.9-2 3.4-2.4-1-2 .9L14 21h-4l-.8-2.4-2-.9-2.4 1-2-3.4 1.9-1.9v-2.8L2.8 8.7l2-3.4 2.4 1 2-.9ZM9 12a3 3 0 1 0 6 0a3 3 0 1 0-6 0",
  plus: "M12 5V19M5 12H19", close: "M6 6L18 18M6 18L18 6", next: "M9 5L16 12L9 19",
  left: "M5 4H19Q21 4 21 6V18Q21 20 19 20H5Q3 20 3 18V6Q3 4 5 4ZM9 4V20",
  right: "M3 4H21V20H3ZM15 4V20",
  mic: "M9 6a3 3 0 0 1 6 0V12a3 3 0 0 1-6 0ZM5 11V12a7 7 0 0 0 14 0V11M12 19V22",
  send: "M12 20V4M5 11L12 4L19 11", check: "M21 12a9 9 0 1 1-18 0a9 9 0 1 1 18 0M8 12l3 3 5-6",
  external: "M10 4H4V20H20V14M14 3H21V10M21 3L10 14",
  chip: "M5 5H19V19H5ZM9 9H15V15H9ZM9 2V5M15 2V5M9 19V22M15 19V22M2 9H5M2 15H5M19 9H22M19 15H22",
  reload: "M21 10A9 9 0 1 0 20 16M21 4V10H15",
  sliders: "M3 7H7M11 7H21M3 17H13M17 17H21M7 4V10H11V4ZM13 14V20H17V14Z",
  shield: "M12 2L21 6V12Q21 18 12 22Q3 18 3 12V6ZM8 12L11 15L16 9",
  folder: "M3 5H10L12 8H21V20H3ZM3 11H21",
  chat: "M5 4H19Q21 4 21 6V15Q21 17 19 17H10L4 21V17Q3 17 3 15V6Q3 4 5 4Z",
  download: "M12 3V16M7 11L12 16L17 11M4 17V21H20V17",
};
const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${icons[name]}"/></svg>`;
document.querySelectorAll("[data-icon]").forEach(i => i.innerHTML = icon(i.dataset.icon));

const all = selector => document.querySelectorAll(selector);
const details = (title, value) => '<details><summary>' + escape(title) + '</summary><pre>' +
  escape(JSON.stringify(value, null, 2)) + '</pre></details>';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let board, wish, formatReport, checkReport, cliInfo, epoch = 0;
let formatError, checkError;
const checks = projectChecks();
$("autoDrc").checked = localStorage.getItem("cg.autoDrc") !== "false";
$("autoDrc").onchange = () => {
  localStorage.setItem("cg.autoDrc",String($("autoDrc").checked));
  metrics();
};
const offline = new Error("本地服务未连接");

function startWork(step) {
  const start = performance.now();
  const rows = Array.from(all(".work"), container => {
    const row = document.createElement("div");
    row.setAttribute("role", "status");
    const time = document.createElement("small");
    time.setAttribute("aria-live", "off");
    row.append(step, time);
    container.append(row);
    return row;
  });
  function tick() {
    const elapsed = "已用 " + Math.floor((performance.now() - start) / 1000) + " 秒";
    for (const row of rows) row.lastChild.textContent = elapsed;
  }
  tick();
  const timer = setInterval(tick, 1000);
  return () => {
    clearInterval(timer);
    for (const row of rows) row.remove();
  };
}

// 仅重试传输失败和暂时不可用。目录错误、检查冲突和 CLI 报错由各自的操作处理。
async function request(path, data) {
  const init = data === undefined ? {} : {
    method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(data),
  };
  for (const pause of ["/api/projects/archive-legacy","/api/project/manufacturing"].includes(path) ? [0] : [0, 200, 500]) {
    if (pause) await sleep(pause);
    let response;
    try {
      response = await fetch(path, path === "/index.html" ? {signal:AbortSignal.timeout(3000)} : init);
      if ([500, 503, 504].includes(response.status)) continue;
      const value = path === "/index.html" ? await response.text() :
        response.ok && path.includes("export-bom?") ? await response.blob() : await response.json();
      if (path === "/index.html" && (!response.ok || !value.includes("CircuitGuard Studio"))) continue;
      $("offline").hidden = true;
      if (!response.ok) throw new Error(value.error || "这次没能完成，请再试一次。");
      return value;
    } catch (error) {
      if (response && !(error instanceof TypeError || error instanceof SyntaxError)) throw error;
    }
  }
  $("offline").hidden = false;
  throw offline;
}
async function stream(path,data,signal) {
  const building = path==="project/build-from-wish";
  const chat = path==="chat/stream";
  const box = document.createElement("div");
  box.className = "progress running";
  box.setAttribute("role","status");
  const phase = document.createElement("span");
  const elapsed = document.createElement("span");
  elapsed.setAttribute("aria-hidden","true");
  elapsed.className = "progress-time";
  box.append(phase,elapsed);
  phase.textContent = building ? "正在规划电路和引脚" : chat ?
    (data.projectDir ? "正在结合当前板子分析…" : "正在看你的需求…") : "正在检查工程…";
  $("welcome").hidden = true;
  $("messages").append(box);
  $("chat").scrollTop = $("chat").scrollHeight;
  const started = performance.now();
  const timer = setInterval(()=>{
    const seconds = Math.floor((performance.now()-started)/1000);
    if (seconds) elapsed.textContent = Math.floor(seconds/60)+":"+String(seconds%60).padStart(2,"0");
  },1000);
  let result, aiState, preview;
  try {
    const response = await fetch("/api/"+path,{signal,
      method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data),
    });
    if (!response.ok) throw new Error((await response.json()).error);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      signal?.throwIfAborted();
      buffer += chunk.value;
      const frames = buffer.split("\n\n");
      buffer = frames.pop();
      for (const frame of frames) {
        const [type,payload] = frame.split("\n");
        const event = JSON.parse(payload.slice(6));
        if (type==="event: ai") {
          aiState = event.state;
          connection(event);
        }
        if (type==="event: preview" && building && typeof event.selection==="string" && !preview) {
          const nearBottom=$("chat").scrollHeight-$("chat").scrollTop-$("chat").clientHeight<90;
          preview=document.createElement("section");
          preview.className="selection-preview";
          const title=document.createElement("strong");
          title.textContent="选型方案 · 等待核验";
          const selection=document.createElement("p");
          selection.textContent=event.selection.replaceAll("**","").replaceAll("\n\n","\n");
          preview.append(title,selection);
          box.before(preview);
          if(nearBottom)$("chat").scrollTop=$("chat").scrollHeight;
        }
        if (type==="event: error") throw new Error(event.error);
        if (type==="event: result") result = event;
        if (type==="event: progress" && event.status==="start") phase.textContent = event.step;
      }
    }
    if (!result) throw new Error("进度流提前断开，请重新检查。");
    return result;
  } catch (error) {
    if ((chat || building) && aiState!=="offline" && (aiState==="running" || error instanceof TypeError || /断开|模型名称/.test(error.message)))
      connection({state:"offline",reason:signal?.aborted ? "调用已中止" : error instanceof TypeError ? "本地服务断开" : error.message});
    if (error instanceof TypeError) throw new Error("本地服务连接失败。"+error.message);
    throw error;
  } finally {
    clearInterval(timer);
    preview?.remove();
    if (signal?.aborted || result?.trace || result?.libraryReport || result?.mode==="draft") box.remove();
    else {
      const summary = progressSummary(path,result);
      box.className = "progress"+(result ? "" : " failed");
      const seconds = Math.round((performance.now()-started)/1000);
      box.textContent = summary+(seconds ? " · "+seconds+" 秒" : result?.mode==="facts"?" · "+Math.round(performance.now()-started)+" 毫秒":"");
    }
  }
}

const api = (path, data) => request("/api/" + path, data);
let probing;
function doctor() {
  return probing ??= probeEda().finally(()=>{ probing=undefined; });
}
async function probeEda() {
  const button = $("doctor");
  if (button.disabled) return;
  button.disabled = true;
  button.className = "";
  $("status").textContent = "检测中";
  try {
    cliInfo = desktop ? await desktop.getDesktopStatus() : (await api("cli/doctor")).value;
  } catch (error) { cliInfo = {hint:error.message}; }
  const indicator = cliIndicator(cliInfo);
  button.className = indicator.css;
  $("status").textContent = indicator.detail;
  button.title = indicator.title;
  button.disabled = false;
  metrics();
  reports();
}
async function connect() {
  $("reconnect").disabled = true;
  try {
    await request("/index.html");
    doctor();
    probeGPT();
    if ($("demo").checked) loadPresets();
  } catch { $("offline").hidden = false; }
  finally { $("reconnect").disabled = false; }
}
$("reconnect").onclick = connect;
$("doctor").onclick = doctor;

const mobile = matchMedia("(max-width: 760px)");
const bench = $("bench");
function panels(side = "") {
  const sidebar = side === "sidebar" && mobile.matches;
  document.body.classList.toggle("sidebar-open", sidebar);
  $("shade").hidden = !sidebar;
  $("toggle").setAttribute("aria-expanded", mobile.matches ? sidebar : !document.body.classList.contains("collapsed"));
}
function openBench() {
  panels();
  if (!bench.open) bench.showModal();
  draw();
}
$("toggle").onclick = () => {
  if (!mobile.matches) document.body.classList.toggle("collapsed");
  panels("sidebar");
};
$("shade").onclick = () => panels();
$("closePreview").onclick = () => bench.close();
$("expand").onclick = $("previewToggle").onclick = openBench;
mobile.onchange = () => panels();
document.addEventListener("keydown", e => {
  if (e.key !== "Escape" || document.querySelector(".rev-dialog[open]")) return;
  if (bench.open && !drawer.open && viewer.net) {
    // 无用户激活时原生 dialog 的 cancel 事件可能不可取消，先拦截按键。
    e.preventDefault();
    isolate("");
    return;
  }
  panels();
});
panels();

const drawer = $("drawer");
const titles = {settings:"设置", open:"打开已有工程", preflight:"仿真纠错预检", technical:"技术详情"};
function show(panel) {
  if (panel==="bom") { openBench(); showTab("catalog"); mode="parts"; choose(""); return; }
  panels();
  for (const section of all("#panels section")) section.hidden = section.id !== panel;
  $("panelTitle").textContent = titles[panel];
  $("panelStatus").textContent = "";
  if (panel === "technical") reports();

  if (!drawer.open) drawer.showModal();
  drawer.scrollTop = 0;
  if (panel === "open") $("project").focus();
}
all("[data-panel]").forEach(button => button.onclick = () => show(button.dataset.panel));
$("close").onclick = () => drawer.close();
drawer.onclick = e => { if (e.target === drawer && e.clientX < drawer.getBoundingClientRect().left) drawer.close(); };
async function copyAnswer(rawText) {
  try {
    await navigator.clipboard.writeText(rawText);
    return true;
  } catch {
    const field = document.createElement("textarea");
    const previous = document.activeElement;
    try {
      field.className = "copy-field";
      field.value = rawText;
      field.readOnly = true;
      document.body.append(field);
      field.select();
      return document.execCommand("copy");
    } catch { return false; }
    finally { field.remove(); previous?.focus({preventScroll:true}); }
  }
}
function reviewCard(review) {
  const card=document.createElement("details");
  card.className="quality";
  const labels={pass:"通过",warn:"复核",fail:"风险",unknown:"未核验"};
  card.innerHTML="<summary>工程审查与开源库依据</summary><strong>"+escape(review.grade)+
    " · "+review.score+" 项通过 / "+review.total+" 项</strong>"+
    review.groups.map(group=>"<section><span class=source>"+escape(group.source)+"</span><small>"+escape(group.method)+"</small>"+
      group.items.map(item=>'<div><b class="'+escape(item.status)+'">'+labels[item.status]+'</b><span>'+
        escape(item.title)+" · "+escape(item.detail)+"</span></div>").join("")+"</section>").join("");
  if (review.undefinedPins?.length) {
    const pins=document.createElement("details");
    pins.innerHTML="<summary>查看方向未定义引脚</summary>"+escape(review.undefinedPins.join("、"));
    card.append(pins);
  }
  return card;
}

function waveChart(w) {
  const rc=w.kind==="rc", color=rc?"#0d887c":"#b9681c";
  const points=w.points.map(p=>rc?[p.tMs,p.v]:[p.currentMa,p.tjC]);
  const xmax=points.at(-1)[0], ymax=rc?w.vdd:Math.ceil(points.at(-1)[1]/20)*20;
  const x=v=>36+252*v/xmax, y=v=>116-94*v/ymax;
  const number=v=>Number(v.toPrecision(3));
  const threshold=rc ? .7*w.vdd : 100;
  const ticks=[0,.25,.5,.75,1].map(f=>
    '<path d="M36 '+y(f*ymax)+'h252" stroke="#e2e9ef"/>'+
    '<text x="30" y="'+(y(f*ymax)+4)+'" text-anchor="end">'+number(f*ymax)+'</text>'+
    '<text x="'+x(f*xmax)+'" y="133" text-anchor="middle">'+number(f*xmax)+'</text>').join("");
  return '<figure><figcaption>'+escape(w.title)+'<small>'+(rc?"电压 V · 时间 ms":"结温 °C · 电流 mA")+
    '</small></figcaption><svg viewBox="0 0 310 142" role="img" aria-label="'+escape(w.title)+'">'+ticks+
    '<path d="M36 '+y(threshold)+'h252" stroke="#9ca9b4" stroke-dasharray="4 3"/>'+
    '<text x="36" y="12">'+(rc?"70% · "+number(threshold)+" V":"提醒 · 100 °C")+'</text>'+
    '<polyline fill="none" stroke="'+color+'" stroke-width="2.3" stroke-linejoin="round" points="'+
    points.map(([a,b])=>x(a)+","+y(b)).join(" ")+'"/>'+
    (rc?[[w.riseMs,threshold]]:points).map(([a,b])=>'<circle cx="'+x(a)+'" cy="'+y(b)+'" r="3.6" fill="'+color+
      '" stroke="white"><title>'+number(a)+(rc?" ms · ":" mA · ")+Number(b.toFixed(3))+(rc?" V":" °C")+'</title></circle>').join("")+
    '</svg></figure>';
}

function postBuildCard({drc,simulation:s},open=false) {
  const card=document.createElement("details");
  card.className="quality postChecks";
  card.open=open;
  const labels={pass:"通过",warning:"提醒",fail:"风险",skip:"跳过"};
  const badge=status=>'<b class="'+(status==="warning"?"warn":escape(status))+'">'+labels[status]+'</b>';
  const official=drc?.official;
  const erc=official?.erc?.map(n=>n===null?"未完成":n+" 组").join("、") || "未完成";
  const local=drc?.local;
  const heading=drc?"成板必检：1. DRC · 2. 模拟仿真排查":"模拟仿真排查";
  const status=s.status==="fail" || official?.groups || local?.errors ? "fail" :
    drc && (!official?.complete || official.erc.some(n=>n>0) || local?.warnings) ? "warning" : s.status;
  card.innerHTML='<summary>'+heading+badge(status)+'</summary>'+
    (drc?'<section><strong>1. DRC 检查</strong><div>本地 · '+(local?escape(local.errors)+" 错误，"+escape(local.warnings)+" 警告":"无本轮报告")+
      '</div><div>官方副本 · ERC '+escape(erc)+' · 网表同步'+(official?.sync?"成功":"未完成")+
      ' · DRC '+(official?.groups==null?"未完成":escape(official.groups)+" 类违规")+'</div>'+
      (official?.error?'<small>'+escape(official.error)+'</small>':'')+'</section>':'')+
    '<section><strong>'+(drc?"2. ":"")+'模拟仿真排查 · '+escape(s.summary)+'</strong><small>'+escape(s.engineLabel)+'</small>'+
    s.checks.map(c=>'<div>'+badge(c.status)+'<span><span class="source">'+escape(c.title)+'</span>'+escape(c.detail)+
      (c.suggestion?'<small class="advice">'+escape(c.suggestion)+'</small>':'')+'</span></div>').join("")+'</section>'+
    (s.error?'<p>'+escape(s.error)+'</p>':'<div class="waveGrid">'+[...s.waveforms].sort((a,b)=>b.kind.localeCompare(a.kind)).map(waveChart).join("")+'</div>'+
    '<details><summary>计算假设与边界</summary>'+s.checks.filter(c=>c.assumptions && c.status!=="skip").map(c=>
      '<p>'+escape(c.title)+' · '+escape(c.assumptions)+'</p>').join("")+
    '<p>网表采用理想电源和等效二极管，省略芯片内部模型及寄生参数。</p></details>'+
    '<details><summary>SPICE 网表 (.cir)</summary><div class="row"><button>复制网表</button><button>下载 .cir</button></div><pre></pre></details>');
  if (s.error) return card;
  card.querySelector("pre").textContent=s.netlist;
  const [copy,download]=card.querySelectorAll("button");
  copy.onclick=async()=>{ copy.textContent=await copyAnswer(s.netlist)?"已复制":"复制失败"; };
  download.onclick=()=>{
    const a=document.createElement("a");
    a.href=URL.createObjectURL(new Blob([s.netlist],{type:"text/plain"}));
    a.download="CircuitGuard.cir";
    a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  };
  return card;
}

function thumbnails(box,images,remove) {
  box.replaceChildren();
  images.forEach((image,i)=>{
    const tile=document.createElement("span"),button=document.createElement("button"),img=new Image();
    img.src="data:"+image.mime+";base64,"+image.dataBase64;
    img.alt=image.name;
    button.title="放大 "+image.name;
    button.append(img);
    button.onclick=()=>{
      const dialog=$("lightbox");
      dialog.querySelector("img").src=img.src;
      dialog.showModal();
    };
    tile.append(button);
    if (remove) {
      const del=document.createElement("button");
      del.textContent="×";
      del.setAttribute("aria-label","移除 "+image.name);
      del.onclick=()=>remove(i);
      tile.append(del);
    }
    box.append(tile);
  });
}

function renderMessage(text,user,lookup) {
  $("welcome").hidden = true;
  const message = document.createElement("div");
  message.className = user ? "message user" : "message";
  if (user) {
    message.textContent=text;
    if (lookup?.images?.length) {
      const box=document.createElement("div");
      box.className="thumbnails";
      thumbnails(box,lookup.images);
      message.append(box);
    } else if (lookup?.imageCount) message.textContent+="\n[图片 "+lookup.imageCount+" 张，未保存原图]";
  }
  else {
    message.innerHTML = '<i data-icon="logo">' + icon("logo") + '</i><div class="markdown">' + renderMarkdown(text) + '</div>';
    const body = message.lastElementChild;
    if (Array.isArray(lookup?.presets) && lookup.presets.length) {
      const grid=document.createElement("div");
      grid.className="board-cards";
      for (const p of lookup.presets.slice(0,3)) {
        if (!p?.boardMm || typeof p.buildPrompt!=="string" || !p.buildPrompt.startsWith("生成这版：")) continue;
        const card=document.createElement("article");
        const recommended=p.tag==="推荐";
        const specs=[p.supplierId,p.pinCount && p.pinCount+" 脚",p.padCount && p.padCount+" 焊盘"].filter(Boolean);
        card.className=recommended?"recommended":"";
        card.innerHTML='<span>'+escape(p.tag)+'</span><strong>'+escape(p.title)+'</strong><small>'+
          escape(p.boardMm.width+"×"+p.boardMm.height+" mm · "+p.layers+" 层 · "+p.voltage+" V")+'</small><p>'+
          escape(p.summary)+'</p><small>'+escape(specs.join(" · ") || "生成时核验料号")+'</small><small>'+
          escape(p.footprintTitle || (p.assemblyMode==="tht"?"直插":"直插 + 贴片"))+'</small>';
        const button=document.createElement("button");
        button.textContent="生成这版";
        if (recommended) button.className="primary";
        button.onclick=()=>{
          if (sending || restoringChat) return;
          prompt.value=p.buildPrompt;
          void send(lookup.presetIntent);
        };
        card.append(button);
        if (p.chipQuery==="C3013945") {
          const buck=document.createElement("button");
          buck.textContent="生成低热耗版";
          buck.onclick=()=>{
            if (sending || restoringChat) return;
            prompt.value=p.buildPrompt;
            void send((lookup.presetIntent || "")+"，使用 AP63203");
          };
          card.append(buck);
        }
        grid.append(card);
      }
      body.append(grid);
    }
    if (typeof lookup?.libraryReport==="string" && lookup.libraryReport) {
      const details = document.createElement("details");
      details.className = "lookup-details";
      const count = Number.isInteger(lookup.libraryCount) ? lookup.libraryCount : 0;
      details.innerHTML = "<summary>查库明细（"+count+" 个型号）</summary>"+renderMarkdown(lookup.libraryReport);
      body.append(details);
    }
    if (lookup?.qualityReview) body.append(reviewCard(lookup.qualityReview));
    if (lookup?.qualityError) body.append("工程审查未完成。"+lookup.qualityError);
    if (lookup?.postBuildChecks) body.append(postBuildCard(lookup.postBuildChecks));
    if (lookup?.nextWish && labs.some(l=>l.extend===lookup.nextWish)) {
      const follow=document.createElement("button");
      follow.textContent="填入追加需求";
      follow.title=lookup.nextWish;
      follow.onclick=()=>{
        if (sending || restoringChat || prompt.value.trim()) return;
        prompt.value=lookup.nextWish;
        input();
        prompt.focus();
      };
      body.append(follow);
    }
    if (lookup?.effort || lookup?.sources?.length) {
      const info=document.createElement("details");
      info.className="lookup-details";
      const sources=lookup.sources ?? [];
      const level={high:"精细",medium:"标准",low:"快速"}[lookup.effort];
      const stats=level ? level+"模式 · 模型用时 "+(lookup.elapsedMs/1000).toFixed(1)+" 秒" : "";
      const tokens=Object.entries(lookup.usage ?? {}).map(([k,n])=>k+" "+n).join(" · ");
      info.innerHTML="<summary>"+[sources.length ? "读取资料 "+sources.filter(p=>p.ok).length+"/"+sources.length : "",stats].filter(Boolean).join(" · ")+
        "</summary>"+sources.map(p=>"<p>"+escape(p.ok ? (p.title || "正文")+(p.truncated?"（截取）":"") : "读取失败 "+p.error)+"<br>"+escape(p.url)+"</p>").join("")+escape(tokens);
      body.append(info);
    }
    const tools=lookup?.trace?.filter(event=>event.type==="tool/result");
    if (tools?.length) {
      const details=document.createElement("details");
      details.className="lookup-details harness-trace";
      const summary=document.createElement("summary");
      summary.textContent="执行轨迹（"+tools.length+" 步工具）";
      details.append(summary);
      for (const event of tools) {
        const row=document.createElement("div");
        const state=event.ok ? event.count!=null ? "命中 "+event.count : "成功" : "失败";
        row.textContent=[event.name,event.detail,event.cached?"缓存"+state:state,
          event.durationMs<100 ? event.durationMs+" ms" : (event.durationMs/1000).toFixed(1)+" s"].filter(Boolean).join(" · ");
        if (!event.ok) row.className="failed";
        details.append(row);
      }
      body.append(details);
    }
    const copy = document.createElement("button");
    copy.className = "copy-answer";
    copy.textContent = "复制";
    let timer;
    copy.onclick = async () => {
      const ok = await copyAnswer(text);
      clearTimeout(timer);
      copy.textContent = ok ? "已复制" : "复制失败";
      timer = setTimeout(()=>{ copy.textContent = "复制"; },1500);
    };
    body.append(copy);
  }
  $("messages").append(message);
}
function say(text, user = false, reply = false, lookup) {
  renderMessage(text,user,lookup);
  $("chat").scrollTop = $("chat").scrollHeight;
  chats.append(text,user,reply,lookup);
  saveChat();
  renderChats();
}
function saveChat() {
  chats.update(order,designText,board?.projectDir,buildReport?.meta,planIntent);
  persistChats();
}
function persistChats() {
  if (desktop) desktop.saveChats(chats.entries).catch(storageError);
  else {
    try { localStorage.setItem("cg.chats",JSON.stringify(chats.entries)); }
    catch { storageError(); }
  }
}
function historyActions(chat,anchor) {
  const menu=$("chatActions");
  menu.replaceChildren();
  function action(label,run) {
    const button=document.createElement("button");
    button.textContent=label;
    button.onclick=()=>{ menu.hidePopover(); run(); };
    menu.append(button);
  }
  function save() { persistChats(); renderChats(); }
  action("重命名",()=>{
    const dialog=$("renameChat"), field=$("chatName");
    field.value=chat.title;
    dialog.returnValue="";
    field.onkeydown=e=>{
      if (e.key==="Enter" && !e.isComposing) { e.preventDefault(); dialog.querySelector(".primary").click(); }
    };
    dialog.onclose=()=>{
      if (dialog.returnValue==="save" && chats.rename(chat.id,field.value)) save();
    };
    dialog.showModal();
    field.select();
  });
  if (chat.projectDir) action(desktop?"打开目录":"查看路径",async()=>{
    if (!desktop) return alert(chat.projectDir);
    try { await desktop.openProjectFolder(chat.projectDir); }
    catch { alert("无法打开此工程目录，请检查路径和权限。"); }
  });
  action(chat.archived?"恢复":"归档",()=>{
    chats.archive(chat.id,!chat.archived);
    save();
  });
  if (!chat.projectDir || chat.archived) action("删除",()=>{
    if (!confirm("删除对话「"+chat.title+"」？工程文件将保留，磁盘上的工程仍可在已成板项目中找到。")) return;
    const active=chat.id===chats.current?.id;
    chats.remove(chat.id);
    if (active) switchChat();
    save();
  });
  menu.showPopover();
  const rect=anchor.getBoundingClientRect();
  menu.style.left=rect.right-12+"px";
  menu.style.top=Math.min(rect.bottom,innerHeight-menu.offsetHeight-8)+"px";
}
function renderChats() {
  const {groups,recent,archived}=chats.sections();
  function rows(container,list) {
    container.replaceChildren();
    for (const [index,chat] of list.entries()) {
      const row=document.createElement("div");
      row.className="historyRow";
      const open=document.createElement("button");
      const version=chat.version ? "v"+chat.version : !chat.projectDir ? "" :
        chat.time ? new Date(chat.time).toTimeString().slice(0,5) : "#"+(list.length-index);
      open.innerHTML=(chat.projectDir?"":"<i>"+icon("chat")+"</i>")+"<span>"+escape(chat.title)+"</span>"+
        (version?"<small>"+escape(version)+"</small>":"");
      open.title=[chat.title,chat.time && new Date(chat.time).toLocaleString(),chat.projectDir].filter(Boolean).join("\n");
      open.setAttribute("aria-current",String(chat.id===chats.current?.id));
      open.onclick=()=>chat.id===chats.current?.id && (!chat.projectDir || board) ? panels() : switchChat(chat.id);
      const more=document.createElement("button");
      more.textContent="···";
      more.setAttribute("aria-label",chat.title+" 更多操作");
      more.onclick=()=>historyActions(chat,more);
      row.append(open,more);
      container.append(row);
    }
  }
  const projects=$("projects");
  const states=new Map([...projects.children].map(el=>[el.dataset.family,el.open]));
  projects.innerHTML=groups.size?"":"<p>暂无已成板项目</p>";
  for (const [family,list] of groups) {
    const group=document.createElement("details");
    group.dataset.family=family;
    group.open=list.some(chat=>chat.id===chats.current?.id) || (states.get(family) ?? (groups.size<=2 || list.length<=2));
    group.innerHTML="<summary>"+escape(family)+" <small>("+list.length+")</small></summary><div></div>";
    rows(group.lastChild,list);
    projects.append(group);
  }
  rows($("chats"),recent);
  if (!recent.length) $("chats").innerHTML="<p>暂无最近对话</p>";
  $("archiveCount").textContent="("+archived.length+")";
  rows($("archivedList"),archived);
  if (!archived.length) $("archivedList").innerHTML="<p>暂无归档</p>";
}
function notify(text) {
  if (drawer.open) $("panelStatus").textContent = text;
  else say(text);
}
function failure(error, fallback) {
  if (error === offline) {
    drawer.close();
    panels();
  } else notify(fallback || error.message);
}

const samples = [
  ...labs.map(l=>l.start),
  "做一块 5 V 双层 555 定时器，70 × 45 mm，带按键、LED 和蜂鸣器，固定安装孔。",
];
async function loadPresets() {
  try {
    const items = await api("presets");
    if (!$("demo").checked) return;
    $("presets").replaceChildren();
    for (const item of items) {
      const button = document.createElement("button");
      button.textContent = item.name;
      button.onclick = () => loadProject(item.projectDir);
      $("presets").append(button);
    }
  } catch (error) { failure(error); }
}
function demo(enabled) {
  $("demo").checked = enabled;
  $("samples").hidden = !enabled;
  $("presets").replaceChildren();
  if (enabled && $("offline").hidden) loadPresets();
}
$("demo").onchange = e => demo(e.target.checked);
all("#samples button").forEach((b,i) => b.onclick = () => {
  $("options").reset();
  updateOrder();
  $("prompt").value = samples[i];
  input();
  $("prompt").focus();
});

let controller, buildReport, conversation = [], designText = "";
const localMode = () => $("chatMode").value;
const model = () => $("model").value.trim() || undefined;
$("model").value = localStorage.getItem("cg.model") || "";
$("chatMode").value = localStorage.getItem("cg.mode")==="offline" ? "offline" : "gpt";
let revision = 0;
function connection(event) {
  revision++;
  const status = aiIndicator({model:model() || $("model").placeholder,...event});
  $("gptStatus").textContent = status.model;
  $("gptDetail").textContent = status.detail;
  $("gpt").className = status.css;
  $("connection").textContent = $("gpt").title = status.title;
}
async function probeGPT() {
  if (localMode()==="offline") return connection({state:"disabled"});
  connection({state:"probing"});
  const id = revision;
  try {
    const status = await api("chat/status");
    if (id!==revision) return;
    $("model").placeholder = status.model;
    connection(status.available ? {state:"ready",reason:"已登录，发送时验证模型和额度"} :
      {state:"offline",reason:status.reason});
  } catch { if (id===revision) connection({state:"offline",reason:"探测失败"}); }
}
$("chatMode").onchange = $("model").onchange = () => {
  localStorage.setItem("cg.mode",localMode());
  localStorage.setItem("cg.model",model() || "");
  input();
  probeGPT();
};
$("stop").onclick = () => controller?.abort();
const fine=$("fine");
fine.checked=localStorage.getItem("cg.fine")==="true";
fine.onchange=()=>localStorage.setItem("cg.fine",String(fine.checked));
let planImages,planIntent;
const chatData = images => ({images,effort:fine.checked?"high":"medium",mode:localMode(),model:model(),history:conversation.slice(-8),
  projectDir:board?.projectDir,pcbUuid:board?.uuid});
const direct = $("direct");
direct.checked = localStorage.getItem("cg.direct")!=="false";
direct.onchange = () => {
  localStorage.setItem("cg.direct",String(direct.checked));
  input();
};
async function build(text,id,automatic,images=planImages) {
  if (!updateOrder()) {
    $("advanced").open = true;
    return say($("sizeHint").textContent);
  }
  const parsed = parseWish(text,{order});
  if (parsed.blocked) return say(explain(parsed.reasons));
  if (localMode()!=="gpt" && !(board && partIntent(text))) return say("许愿直出需要本地 GPT。请在设置里启用，或切到仅规划。");
  if (automatic) applyOrder(parsed.patch);
  controller = new AbortController();
  input();
  const result = await stream("project/build-from-wish",{...chatData(images),text,
    options:{order},direct:automatic,confirmed:!automatic,outputRoot,presetIntent:automatic?undefined:planIntent},controller.signal);
  if (id!==epoch) return;
  controller=undefined;
  input();
  if (result.mode==="clarification") {
    conversation.push("用户 "+text,"助手 "+result.answer);
    say(result.answer,false,true,result);
    if (result.retained?.length) say("已保留中间文件\n"+result.retained.join("\n"));
    return;
  }
  await openGenerated(result,text);
}
async function openGenerated(result,text) {
  if (result.presetOrder) applyOrder(result.presetOrder);
  if (result.mode==="draft") conversation.push("用户 "+text,"助手 "+result.answer);
  void refreshRecent(result.projectDir);
  await loadProject(result.projectDir,undefined,undefined,result);
}
$("build").onclick = async () => {
  const hint = pendingBuildHint();
  if (hint) return say(hint);
  const id = epoch;
  sending = true;
  input();
  try {
    await build(designText,id,false);
  } catch (error) {
    if (id===epoch) say(error.name==="AbortError" ? "已停止生成。已写出的中间文件保留在独立目录。" : error.message);
  } finally { controller=undefined; sending=false; input(); }
};

$("calcKind").onchange = () => {
  const i = $("calcKind").selectedIndex;
  $("calcLabel").textContent = ["电流 A","线宽 mil","目标阻抗 Ω"][i];
  $("calcValue").value = [1,8,50][i];
  $("dielectric").hidden = !i;
  $("calcResult").textContent = "";
};
$("calculate").onclick = async () => {
  const kind = $("calcKind").value, i = $("calcKind").selectedIndex;
  const params = {type:"microstrip",height:$("calcHeight").valueAsNumber,thickness:order.copperOz*1.4,
    [["current","width","targetImpedance"][i]]:$("calcValue").valueAsNumber};
  try {
    const r = await api("toolkit/calc",{kind,params});
    $("calcResult").textContent = order.copperOz+" oz · "+(i ?
      "Er 4.3 · "+(r.width ? r.width+" mil · ":"")+r.impedance+" Ω" :
      "温升 10 °C · "+r.mil+" mil / "+r.mm+" mm")+"（估算）";
  } catch (error) { $("calcResult").textContent=error.message; }
};

const prompt = $("prompt");
let sending = false, restoringChat = false, speech;
const composer=prompt.closest(".composer");
const picker=$("imageFiles");
$("lightbox").onclick=()=>$("lightbox").close();
$("lightbox").onclose=()=>$("lightbox").querySelector("img").removeAttribute("src");
function refreshAttachments() {
  thumbnails($("attachments"),prompt.attachments ?? [],i=>{
    prompt.attachments.splice(i,1);
    refreshAttachments();
  });
  input();
}
async function attach(files) {
  if (sending || restoringChat || !files.length) return;
  const id=epoch;
  const list=Array.from(files);
  if (list.length+(prompt.attachments?.length ?? 0)>4) return notify("最多添加 4 张图片。");
  if (list.some(f=>!["image/png","image/jpeg","image/webp"].includes(f.type) || !f.size || f.size>6*1024*1024))
    return notify("请选择每张不超过 6 MB 的 PNG、JPEG 或 WebP 图片。");
  try {
    const images=await Promise.all(list.map(file=>new Promise((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve({name:file.name,mime:file.type,dataBase64:reader.result.split(",")[1]});
      reader.onerror=reject;
      reader.readAsDataURL(file);
    })));
    if (epoch!==id || sending) return;
    prompt.attachments ??= [];
    if (images.length+prompt.attachments.length>4) return notify("最多添加 4 张图片。");
    prompt.attachments.push(...images);
    refreshAttachments();
    prompt.focus();
  } catch { notify("图片读取失败。"); }
}
$("addImage").onclick=()=>picker.click();
picker.onchange=()=>{ void attach(picker.files); picker.value=""; };
prompt.onpaste=e=>{
  if (e.clipboardData.files.length) { e.preventDefault(); void attach(e.clipboardData.files); }
};
composer.ondragover=e=>{ if (e.dataTransfer.types.includes("Files")) { e.preventDefault(); e.stopPropagation(); } };
composer.ondrop=e=>{ e.preventDefault(); e.stopPropagation(); document.body.classList.remove("dropping"); void attach(e.dataTransfer.files); };
function pendingBuildHint(){
  // 明确料号、位号和引脚的编辑只依赖嘉立创客户端。
  return buildHint({sending,direct:direct.checked,designText,mode:localMode(),partEdit:!!(board && designText && partIntent(designText))});
}
function input() {
  prompt.style.height = "auto";
  prompt.style.height = prompt.scrollHeight + "px";
  $("modeLabel").textContent = direct.checked ? "许愿直出" : "仅规划";
  $("model").disabled = $("chatMode").disabled = direct.disabled = sending;
  fine.disabled=$("addImage").disabled=sending || restoringChat;
  $("build").hidden = direct.checked || !designText;
  $("build").disabled = sending;
  $("build").title = pendingBuildHint() || "按当前方案生成独立工程";
  $("stop").hidden = !sending || !controller;
  $("send").disabled = sending || restoringChat || (!prompt.value.trim() && !prompt.attachments?.length);
  for (const b of all(".board-cards button")) b.disabled=sending || restoringChat;
  revisionControls();
}
prompt.oninput = () => {
  if (speech || $("speechHint").textContent) stopSpeech();
  input();
};
prompt.onkeydown = e => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
    e.preventDefault();
    send();
  }
};
$("send").onclick = send;
const unsupported = "当前环境不支持语音，请直接打字或使用系统听写 Win+H";
function stopSpeech(hint = "") {
  const current = speech;
  speech = null;
  $("mic").setAttribute("aria-pressed", "false");
  $("speechHint").textContent = hint;
  try { current?.abort(); } catch { /* 语音会话可能已经结束 */ }
}
$("mic").onclick = () => {
  if (speech) return stopSpeech();
  try {
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition) return stopSpeech(unsupported);
    const current = speech = new Recognition();
    const original = prompt.value;
    current.lang = "zh-CN";
    current.interimResults = true;
    current.onresult = e => {
      if (current !== speech) return;
      prompt.value = (original + Array.from(e.results, r => r[0].transcript).join("")).slice(0, prompt.maxLength);
      input();
    };
    current.onerror = () => { if (current === speech) stopSpeech(unsupported); };
    current.onend = () => { if (current === speech) stopSpeech(); };
    $("mic").setAttribute("aria-pressed","true");
    $("speechHint").textContent = "正在听，点麦克风停止。识别后可修改再发送。";
    current.start();
  } catch { stopSpeech(unsupported); }
};


function explain(reasons) {
  const tips = [
    [/禁止市电/, "市电和高压有触电风险，我不能为这类输入规划电路。可以改用外部稳压的 5 V 直流供电。"],
    [/单电源/, "目前只能按一种低压电源来规划。请选择 3.3 V 或 5 V，并确认供电电压和描述一致。"],
    [/层铜板/, "我目前只能规划单层或双层板。先试试双层，布线会更灵活。"],
    [/直插封装/, "当前限定为直插封装。如需使用贴片器件，请在「板子规格与工艺 → 封装工艺」中切换为「直插+贴片」或「仅贴片 SMD」。"],
    [/大电流/, "大电流负载需要额外评估发热，可以先做一块只带指示灯的小电流控制板。"],
    [/电池/, "我还不能检查电池和充放电保护，可以改用外部稳压的 3.3 V 或 5 V 电源。"],
    [/射频/, "无线和天线设计需要专门的布局检查，可以先用有线串口通信。"],
    [/高速/, "高速信号需要更严格的布线检查，可以先用低速串口。"],
    [/板框/, "板子的宽度和高度都需要大于零，请再确认一下尺寸。"],
  ];
  const advice = tips.filter(([test]) => reasons.some(reason => test.test(reason))).map(([,tip]) => tip);
  if (reasons.some(r => r.includes("禁止市电")) && advice[1]?.includes("一种低压")) advice.splice(1,1);
  return advice.join("\n") || "这个需求暂时超出了可规划的范围，可以换一种描述再试试。";
}
let order = readOrder(), info = orderInfo(order);
const fields = $("options");
const visibleFields = pcbOrderSchema.filter(f=>!f.uiHidden);
for (const f of visibleFields) {
  if (f.key==="boardMm") {
    const dimension = (key,label)=>'<input type="number" id="'+key+'" aria-label="'+label+' (mm)" required step="any" value="'+f.initial[key]+'">';
    fields.insertAdjacentHTML("beforeend",'<div class="boardSize">'+escape(f.label)+'<div class="row">'+
      dimension("width","宽度")+' × '+dimension("height","高度")+' mm</div></div>');
  } else {
    fields.insertAdjacentHTML("beforeend",'<label>'+escape(f.label)+'<select id="'+escape(f.key)+'">'+
      f.choices.map(c=>'<option value="'+escape(c.value)+'"'+(c.value===f.initial ? " selected" : "")+'>'+escape(c.label)+'</option>').join("")+'</select></label>');
  }
}
function boardSummary(size,layers) {
  return [size && size.width+" × "+size.height+" mm",layers+" 层铜箔"].filter(Boolean).join(" · ");
}
function updateOrder() {
  const values = {...order,boardMm:{width:$("width").valueAsNumber,height:$("height").valueAsNumber}};
  for (const f of visibleFields) if (f.choices) values[f.key] = f.choices[$(f.key).selectedIndex].value;
  try { order = readOrder(values); }
  catch (error) { $("sizeHint").textContent = error.message; $("brief").textContent = "请核对尺寸"; return false; }
  info = orderInfo(order);
  $("brief").textContent = boardSummary(order.boardMm,order.layers);
  $("sizeHint").textContent = info.sizeWarnings.join(" ");
  draw(!board);
  return true;
}
fields.oninput = () => { if (!board) previewView="sample"; if (updateOrder() && chats.current) saveChat(); };
fields.onsubmit = e => e.preventDefault();
function applyOrder(patch) {
  order = readOrder({...order,...patch});
  for (const [key,value] of Object.entries(patch)) {
    if (key==="boardMm") {
      $("width").value = value.width;
      $("height").value = value.height;
    } else if (visibleFields.some(f=>f.key===key)) $(key).value = value;
  }
  updateOrder();
}

function describe(s) {
  const parts = s.devices.length ? "，带" + s.devices.join("、") : "";
  const functions = s.modules.filter(m => !["指示","按键输入","蜂鸣报警"].includes(m));
  const pkgLabel = s.packageType === "SMD" ? "贴片（SMD）" : s.packageType === "MIXED" ? "直插+贴片混装" : "直插（THT）";
  return "收到，我会按" + (s.layers === 1 ? "单层" : "两层") + pkgLabel + "板来规划，" + s.voltage + " V 供电" + parts + "。" +
    (functions.length ? "\n需要实现的功能有" + functions.join("、") + "。" : "") +
    (board ? "\n这只是需求规划，不会更改已打开的工程。" : "\n目前是需求规划，打开已有工程后就能查看实际布局。");
}
async function plan(text, id, images, presetIntent) {
  if (!updateOrder()) {
    $("advanced").open = true;
    throw new Error($("sizeHint").textContent);
  }
  const options = {order};
  const original = text;
  // 追加零件时沿用上一轮已接受的需求，仍由同一解析器核对整条需求。
  if (!labAction(text) && !(board && (partIntent(text) || parseLabEdit(text))) && wish && !wish.blocked && /^(?:请|帮我)?(?:再加|再来|加上|增加|还要|再装)/.test(text)) {
    const last = wish.spec;
    const keep = last.locks;
    options.lockHoles ||= keep.holes;
    options.lockConnectors ||= keep.connectors;
    options.lockPower ||= keep.power;
    text = [last.packageType, ...last.modules, ...last.devices,
      ...keep.designators.map(name => "保护" + name), text].join("，");
  }
  controller = new AbortController();
  input();
  const result = await stream("chat/stream",{...chatData(images),text,options,outputRoot,presetIntent,planOnly:!direct.checked},controller.signal);
  if (id !== epoch) return;
  if (result.projectDir) return openGenerated(result,original);
  if (result.mode==="calculator") return say(result.answer);
  const patch = Object.keys(result.patch).length>0 && !result.isProcessQuestion;
  if (patch && JSON.stringify(options.order)===JSON.stringify(order)) {
    if (!board) previewView="sample";
    applyOrder(result.patch);
    planImages=designText===text ? images : undefined;
  }
  const specOnly = result.hits.length && !result.spec.modules.length && !result.spec.devices.length;
  if (specOnly && wish && !wish.blocked && !result.blocked)
    result.spec = {...wish.spec,order:result.order,boardMm:result.order.boardMm,layers:result.order.layers,voltage:result.spec.voltage};
  const response = result.answer || (result.blocked ? explain(result.reasons) :
    !specOnly && !isBuildWish(original) && !result.spec.devices.length && !result.spec.modules.length ?
      "离线规则无法分析这个问题，可在设置中检查本地 GPT。" :
    specOnly ? "已记录工艺偏好，工程文件保持不变。" : describe(result.spec));
  conversation.push("用户 "+original,"助手 "+response);
  conversation = conversation.slice(-8);
  if (result.blocked) designText = "";
  if (!result.isProcessQuestion) {
    wish = result;
    if (result.planned && !direct.checked) {
      designText = result.presetPrompt || text;
      planIntent = result.presetIntent || presetIntent;
      planImages = images;
    }
    else if (!specOnly || result.blocked) designText = "";
  }
  say(response,false,true,result);
  metrics();

}
async function send(presetIntent) {
  if(typeof presetIntent!=="string") presetIntent=undefined;
  const images=prompt.attachments;
  const text = prompt.value.trim() || (images?.length ? "请分析图片中的内容。" : ""), id = epoch;
  if (!text || sending || restoringChat) return;
  stopSpeech();
  sending = true;
  prompt.value = "";
  input();
  if (images?.length) {
    prompt.attachments=undefined;
    refreshAttachments();
    say(text,true,false,{images});
  } else say(text,true);
  try {
    const attached=images?.length || /https?:\/\//i.test(text);
    if (attached && !(direct.checked && isBuildWish(text))) return await plan(text,id,images);
    if (localMode()==="offline" && /^(你好|您好|嗨|你能做什么|帮助)[？?！!。]*$/.test(text))
      return say("你好！可以告诉我需要哪些功能、用几伏供电，也可以打开已有工程，检查电路或导出零件清单。");
    if (/^(请|帮我|我想)?打开(已有|这个|本地)?工程/.test(text)) return await pick();
    if (/^(查看|打开)?技术详情/.test(text)) return show("technical");
    if (/^(请|帮我)?(查看|看看|打开|导出)?(零件清单|bom|有哪些零件)/i.test(text))
      return board ? show("bom") : say("打开工程后就能查看和导出零件清单。");
    if (board && /^(请|帮我)?(运行|执行|开始)?(仿真|预检)/.test(text)) return await simulate();
    if (board && /^(请|帮我)?(运行|开始|检查|做一下|执行)?(能不能做$|检查一下|检查工程|真实检查|drc|格式校验|检查格式)/i.test(text))
      return await check(text.includes("格式"));
    if (board && /多少(个)?(零件|元件|安装孔)/.test(text))
      return say("这块板上有 " + board.components.length + " 个零件、" + (board.holes?.length ?? 0) + " 个安装孔。");
    const labEdit=board && /^LAB_(GPIO|I2C|MULTI)$/.test(board.name) && parseLabEdit(text);
    if (direct.checked && (isBuildWish(text) || labEdit || (board && partIntent(text))) && !text.startsWith("生成这版：")) {
      designText = "";
      return await build(text,id,true,images || []);
    }
    await plan(text,id,undefined,presetIntent);
  } catch (error) {
    if (id !== epoch) return;
    if (error.name==="AbortError") return say("已停止生成。");
    failure(error);
  } finally {
    controller=undefined;
    sending = false;
    input();
  }
}

const projectName = dir => {
  const parts = dir.split(/[\\/]/);
  return parts.at(-1) === "project" ? parts.at(-2) : parts.at(-1);
};
let refreshId=0;
async function refreshRecent(dir) {
  const id=++refreshId;
  let recent=[];
  try {
    if (desktop) {
      if (dir) await desktop.addRecentProject(dir);
      recent=await desktop.getRecentProjects();
    } else {
      recent=JSON.parse(localStorage.getItem("recent") || "[]");
      if (dir) {
        recent=[dir,...recent.filter(p=>p!==dir)].slice(0,6);
        localStorage.setItem("recent",JSON.stringify(recent));
      }
    }
  } catch { /* 存储不可用不影响当前工程 */ }
  try {
    const {groups}=await api("projects/archive"+(outputRoot?"?outputRoot="+encodeURIComponent(outputRoot):""));
    if (id!==refreshId) return;
    const projects=groups.flatMap(group=>group.projects);
    for (const projectDir of recent) projects.push({projectDir,title:projectName(projectDir)});
    chats.setProjects(projects);
    renderChats();
  } catch (error) { $("storageError").textContent=error.message; }
}
$("organize").onclick=async event=>{
  if (!event.isTrusted || sending || restoringChat || !confirm("将保存位置下的旧 Board-* 工程按板型移入版本目录？正在打开或包含链接的工程会跳过。")) return;
  $("organize").disabled=true;
  try {
    const {moved,skipped}=await api("projects/archive-legacy",{outputRoot,projectDir:board?.projectDir});
    chats.relocate(moved);
    persistChats();
    if (!desktop) localStorage.setItem("recent",JSON.stringify(JSON.parse(localStorage.getItem("recent") || "[]")
      .map(path=>moved.find(item=>item.from===path)?.to || path)));
    await refreshRecent();
    alert("已整理 "+moved.length+" 个工程，跳过 "+skipped.length+" 个。"+(skipped.length?"\n"+skipped.join("、"):""));
  } catch (error) { alert(error.message); }
  finally { $("organize").disabled=false; }
};

async function pick(folder = false) {
  bench.close();
  panels();
  if (!desktop || (folder!==true && !drawer.open && $("demo").checked)) return show("open");
  try {
    const dir = await desktop.pickProjectDir(folder===true);
    if (dir) await loadProject(dir);
  } catch (error) {
    const reason = error.message.split("Error: ").pop();
    notify(/^[\u4e00-\u9fff]/.test(reason) ? reason : "没有打开工程，请重新选择或拖入工程、归档或单文档。");
  }
}
all("[data-open]").forEach(button => button.onclick = pick);
$("load").onclick = () => loadProject($("project").value.trim());
$("project").onkeydown = e => { if (e.key === "Enter" && !e.isComposing) $("load").click(); };
if (desktop) {
  const button = document.createElement("button");
  button.innerHTML = '<i>' + icon("folder") + '</i>选择';
  button.onclick = pick;
  $("project").parentElement.append(button);
  const folder = document.createElement("button");
  folder.textContent = "选择工程文件夹";
  folder.onclick = () => pick(true);
  $("open").append(folder);
  $("sidebar").querySelector("[data-open]").onclick = () => show("open");
  displaySaveDir(outputRoot);
  for (const change of all("[data-change-dir]")) {
    change.hidden = false;
    change.onclick = async () => {
      try {
        const dir = await desktop.pickSaveDir();
        if (dir) { displaySaveDir(dir); await refreshRecent(); }
      } catch (error) { notify(error.message.split("Error: ").pop()); }
    };
  }
  desktop.onProjectDrop(dir => {
    if (!dir) return notify("请拖入 .eprj3、.epro2、.epro、.zip、.epcb2、.esch2 或工程文件夹。");
    loadProject(dir);
  });
}
window.addEventListener("dragover", e => {
  if (!e.dataTransfer.types.includes("Files")) return;
  e.preventDefault();
  if (desktop) document.body.classList.add("dropping");
});
window.addEventListener("dragleave", e => { if (!e.relatedTarget) document.body.classList.remove("dropping"); });
window.addEventListener("drop", e => {
  e.preventDefault();
  document.body.classList.remove("dropping");
  if (!desktop && e.dataTransfer.types.includes("Files")) show("open");
});

function resetProject(data,generated) {
  checks.reset();
  edaView=false;
  edaImage=undefined;
  edaError="";
  controller?.abort();
  designText="";
  if (generated?.mode!=="draft") conversation=[];
  buildReport=generated;
  planImages=planIntent=undefined;
  $("reviewTab").hidden=!generated?.qualityReview;
  $("reviewPanel").replaceChildren();
  if (generated?.qualityReview) $("reviewPanel").append(reviewCard(generated.qualityReview));
  previewView="hero";
  $("build").hidden=true;
  board = data;
  $("orderLabel").textContent=board ? "新设计参数" : "板子规格与工艺";
  wish = formatReport = formatError = undefined;
  checkReport = generated?.official;
  checkError = generated?.officialError;
  $("title").textContent = board?.name || "新设计";
  $("project").value = board?.projectDir || "";
  $("search").value = chosen = "";
  simReport = generated?.postBuildChecks?.simulation;
  simError = simReport?.error;
  if (simError) simReport=undefined;
  viewer=createViewer(board);
  mode = "parts";
  $("boardInfo").hidden = !board;
  $("viewerTabs").hidden=!board?.pcbCount;
  showTab(board?.pcbCount ? "layerPanel" : board ? "catalog" : "");
  $("netOnly").innerHTML='<option value="">只看网络 · 全部</option>'+Object.keys(board?.graph.nets ?? {})
    .sort().map(n=>`<option value="${escape(n)}">${escape(n)}</option>`).join("");
  $("netOnly").disabled=$("netOnly").length===1;
  updatePanels();
  $("formatSummary").textContent = "";

  renderTree();
  $("inventory").disabled=!board;
  $("download").disabled=!board || !!board.schematic;
  $("manufacture").disabled=!board || board.readOnly || board.pcbCount!==1;
  $("manufacturingFiles").replaceChildren();
  $("manufacturingFiles").hidden=true;
  if (board) {
    $("source").textContent = (board.importLabel ? board.importLabel+" · " : "")+board.source + (board.pcbCount ? " · "+board.boardName+" · "+board.documentName : "")+
      " · "+(board.previewHint || previewNote());
  }
  draw(true);
  metrics();
}
$("new").onclick = () => switchChat();
async function switchChat(chatId) {
  epoch++;
  const chat = chats.select(chatId);
  restoringChat = false;
  $("load").disabled = false;
  panels();
  stopSpeech();
  prompt.attachments=undefined;
  refreshAttachments();
  $("messages").replaceChildren();
  $("welcome").hidden = false;
  $("options").reset();
  order = readOrder();
  updateOrder();
  $("advanced").open = false;
  resetProject();
  prompt.value = "";
  renderChats();
  if (chat) {
    try { applyOrder(readOrder(chat.order)); }
    catch { $("sizeHint").textContent = "原工艺配置不可用，已恢复默认值。"; }
    for (const m of chat.messages) renderMessage(m.text,m.user,m);
    $("chat").scrollTop = $("chat").scrollHeight;
    if (chat.projectDir) {
      restoringChat = true;
      input();
      const loading = loadProject(chat.projectDir,undefined,undefined,undefined,true);
      const id = epoch;
      await loading;
      if (epoch!==id) return;
      restoringChat = false;
    }
    conversation = chat.messages.filter(m=>m.user || m.reply).slice(-8).map(m=>(m.user?"用户 ":"助手 ")+m.text);
    designText = chat.designText || "";
    planIntent = chat.planIntent;
  }
  input();
  prompt.focus();
}
let treeOpen=true;
$("treeToggle").onclick=()=>{
  treeOpen=!treeOpen;
  $("tree").hidden=!treeOpen;
  $("treeToggle").setAttribute("aria-expanded",String(treeOpen));
};
function renderTree() {
  const tree=board?.tree, nav=$("tree");
  $("treeToggle").hidden=!tree?.boards.length;
  nav.hidden=!tree?.boards.length || !treeOpen;
  $("treeToggle").setAttribute("aria-expanded",String(!nav.hidden));
  nav.replaceChildren();
  if (!tree) return;
  const title=document.createElement("strong");
  title.title=title.textContent=tree.name;
  nav.append(title);
  function group(parent,title,cls="") {
    const node=document.createElement("details"),label=document.createElement("summary");
    node.open=true;node.className=cls;
    label.title=label.textContent=title;
    node.append(label);parent.append(node);
    return node;
  }
  function entry(parent,d,page=false) {
    const button=document.createElement("button");
    button.className=page?"sch":"board";
    button.textContent=(page?"▤  ":"▣  ")+d.title;
    button.title=(page?"原理图图页 · ":"PCB · ")+d.title;
    button.disabled=!d.uuid;
    button.setAttribute("aria-current",String(d.uuid===(page?board.schPageUuid:board.uuid)));
    button.onclick=()=>loadProject(board.projectDir,page?undefined:d.uuid,page?d.uuid:undefined);
    parent.append(button);
  }
  for (const b of tree.boards) {
    const node=group(nav,b.title);
    for (const s of b.schematics) {
      const folder=group(node,"原理图 · "+s.title,"sch");
      if (s.pages.length>8 && !board.schematic) folder.open=false;
      for (const p of s.pages) entry(folder,p,true);
    }
    for (const pcb of b.pcbs) entry(node,pcb);
  }
  nav.querySelector('[aria-current="true"]')?.scrollIntoView({block:"nearest"});
}
async function loadProject(projectDir, pcbUuid, schPageUuid, generated, restoring=false) {
  panels();
  if (!restoring) restoringChat = false;
  controller?.abort();
  checks.reset();
  const id = ++epoch;
  const done = startWork(generated ? "正在打开预览" : "正在读取工程和电路板布局");
  $("load").disabled = true;
  $("panelStatus").textContent = "";
  try {
    let data = await api(schPageUuid?"project/inspect-sch":"project/inspect",{projectDir,pcbUuid,schPageUuid,compact:true});
    if (!data.pcbCount && !data.schematic && data.tree?.boards.some(b=>b.schematics.some(s=>s.pages.length)))
      data=await api("project/inspect-sch",{projectDir});
    if (id !== epoch) return;
    drawer.close();
    resetProject(data,generated);
    if (restoring) {
      if (!chats.current?.messages.length) renderMessage("已打开「"+data.name+"」，共 "+data.components.length+" 个器件。",false);
      if (!$("preview").offsetWidth) openBench();
      return;
    }
    if (generated && !$("preview").offsetWidth) openBench();
    if (data.pcbCount) requestAnimationFrame(async ()=>{
      if (id!==epoch) return;
      if (!simReport && !simError) void simulate(true);
      if (generated || autoDrcHint(data,$("autoDrc").checked,true)) return;
      await doctor();
      if (id===epoch && !checkReport && !checkError && !drcHint()) void check(false,true);
    });
    if (pcbUuid || schPageUuid) return;
    if (!generated) refreshRecent(data.projectDir);
    if (generated) {
      if (generated.mode==="draft") return say(generated.answer,false,true,generated);
      const {official,officialError,warningCount} = generated;
      const review = official ? checkSummary(official).brief : "未完成，"+officialError;
      return say("**"+data.name+"** · "+data.components.length+" 个器件 · "+data.kpi.netCount+" 个网络\n"+
        "\n- 已保存到 `"+generated.projectDir+"`"+
        "\n- 本地网表一致，ERC、DRC、焊盘检查通过，"+warningCount+" 条警告。请复核封装、极性和引脚。"+
        "\n- 官方副本 "+review+"。详情见「技术详情」。\n"+generated.checkLine,false,true,generated);
    }
    say((data.importLabel ? data.importLabel+" · " : "")+"已打开「" + data.name + "」，有 " + data.components.length + " 个零件。"+
      (data.pcbCount>1 ? "当前 "+data.boardName+" · "+data.documentName+"，可在工作台切换。" : "")+
      (data.previewHint || "可以检查电路或导出零件清单。"));
  } catch (error) {
    if (id === epoch) {
      if (generated) say("工程已写入 "+generated.projectDir+"，预览失败。"+error.message);
      else failure(error);
    }
  } finally {
    done();
    if (id===epoch) { $("load").disabled = false; metrics(); }
  }
}
let opening = false;
async function openEda(e) {
  if (!e.isTrusted || $("openEda").disabled || !board || board.readOnly || !desktop) return;
  bench.close();
  const current = board;
  opening = $("openEda").disabled = true;
  const done = startWork("正在嘉立创 EDA 中打开工程");
  try {
    const dir = await desktop.openInEda(current.projectDir);
    if (board === current) say(dir ? "已在嘉立创 EDA 中打开 " + dir : "已取消打开。");
  } catch (error) {
    if (board === current) say("这次没能打开工程。"+error.message);
  } finally {
    done();
    opening = false;
    metrics();
    doctor();
  }
}
$("openEda").onclick = openEda;

let edaView=false, edaImage, rendering=false, edaError="";
function renderControls() {
  for (const button of all(".renderEda")) {
    button.hidden=!board?.pcbCount;
    button.disabled=rendering || checks.busy("drc") || !!board?.readOnly;
    button.textContent=rendering ? "渲染中…" : edaView ? "返回 2D" : "实图渲染";
    button.title=board?.readOnly ? "仅支持 .eprj3 和 .epro2 工程" : "嘉立创 EDA 真实渲染 · 无头临时副本";
    button.setAttribute("aria-pressed",String(edaView));
  }
}
all(".renderEda").forEach(button=>button.onclick=async ()=>{
  if (!board?.pcbCount || button.disabled) return;
  if (edaImage) {
    viewer.net="";
    edaView=!edaView;
    return draw(true);
  }
  const current=board;
  rendering=true;
  edaError="";
  metrics();
  const done=startWork("正在临时副本上获取嘉立创 EDA 3D 画面");
  try {
    const result=await api("project/render-eda",{projectDir:current.projectDir,pcbUuid:current.uuid});
    if (board!==current) return;
    const img=new Image();
    img.src=result.image;
    await img.decode();
    if (board!==current) return;
    // 官方引擎偶尔只返回黑帧。不可把空白帧当作工程快照缓存。
    const sample=document.createElement("canvas");
    sample.width=sample.height=32;
    const ctx=sample.getContext("2d");
    ctx.drawImage(img,0,0,32,32);
    const pixels=new Uint32Array(ctx.getImageData(0,0,32,32).data.buffer);
    if (pixels.every(p=>p===pixels[0])) throw new Error("官方预览返回了空白画面。");
    edaImage=img;
    viewer.net="";
    edaView=true;
    draw(true);
  } catch (error) {
    if (board!==current) return;
    edaError="本次无头模式未能导出 3D 渲染图。"+error.message;
    draw();
    if (!bench.open) say(edaError+" 可在桌面版 PCB 工作台中打开嘉立创 EDA 查看真 3D。");
  } finally { rendering=false; done(); metrics(); }
});
$("manufacture").onclick = async () => {
  if (!board || $("manufacture").disabled) return;
  const current=board, panel=$("manufacturingFiles");
  $("manufacture").disabled=true;
  panel.replaceChildren();
  panel.hidden=true;
  const done=startWork("正在副本中复验 ERC、同步与 DRC，核对制造文件");
  try {
    const result=await api("project/manufacturing",{projectDir:current.projectDir,pcbUuid:current.uuid});
    if(current!==board) return;
    if(result.pcbUuid!==current.uuid) throw Error("导出版本与当前 PCB 不一致。");
    panel.textContent=result.size.width+" × "+result.size.height+" mm · "+result.parts+" 个装配位号 · "+
      result.drills+" 个钻孔 · DRC 0 类违规 · ERC "+result.ercWarnings+" 组警告。"+result.simulation+"。下单前请复核警告、孔槽和装配方向。";
    panel.append(document.createElement("br"));
    for(const [key,title,name] of [["gerber","Gerber 与钻孔","Gerber.zip"],["placement","贴片坐标","PickAndPlace.xlsx"],["bom","分组 BOM","BOM.xlsx"]]) {
      const link=document.createElement("a");
      link.textContent=title;
      link.href="data:"+(key==="gerber"?"application/zip":"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")+";base64,"+result[key];
      link.download="CircuitGuard-"+current.uuid+"-"+name;
      panel.append(link);
    }
  } catch(error) {
    if(current===board) panel.textContent="未导出。"+error.message;
  } finally {
    done();
    if(current===board) {
      $("manufacture").disabled=false;
      panel.hidden=false;
      panel.scrollIntoView({block:"nearest"});
    }
  }
};
$("download").onclick = async () => {
  if (!board || $("download").disabled) return;
  bench.close();
  const current = board;
  const done = startWork("正在导出零件清单");
  $("download").disabled = true;
  $("panelStatus").textContent = "";
  try {
    const file = await api("project/export-bom?projectDir=" + encodeURIComponent(current.projectDir) +
      (current.uuid ? "&pcbUuid="+encodeURIComponent(current.uuid) : ""));
    if (current !== board) return;
    const a = document.createElement("a");
    a.href = URL.createObjectURL(file);
    a.download = "CircuitGuard-BOM.csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    notify("已请求下载零件清单，采购前请核对零件和封装。");
  } catch (error) { if (current === board) failure(error); }
  finally {
    done();
    if (current === board) $("download").disabled = false;
  }
};

let mode = "parts", chosen = "", viewer=createViewer();
const empty = text => "<p>" + escape(text) + "</p>";
const svg = $("sampleBoard"),pcb=$("pcb"),renderer=canvasRenderer(pcb,$("thumb"));
const ref = c => c.designator || c.uniqueId || c.id;
const endpoints = list => list?.map(e => (e.designator || e.componentId || "独立") + "." + e.padNumber).join(" · ") || "—";
const matches = (value, q) => String(value ?? "").toLowerCase().includes(q);
function table(headers, rows) {
  if (!rows.length) return empty("没有匹配的记录。");
  return "<table><thead><tr>" + headers.map(h=>"<th>"+escape(h)+"</th>").join("") + "</tr></thead><tbody>" +
    rows.map(({pick, cells,net})=>`<tr tabindex="0" data-pick="${escape(pick)}" class="${pick===chosen?"active":""}">`+
      cells.map(v=>"<td>"+escape(v)+"</td>").join("") +
      (net ? `<td><button data-isolate="${escape(net)}">只看此网络</button></td>` : "")+"</tr>").join("") + "</tbody></table>";
}

let bounds, frame;
function fit() {
  frame = {...bounds};
  view();
}
function view() { if (board) return renderer.view(frame); svg.setAttribute("viewBox", [frame.x, frame.y, frame.w, frame.h].join(" ")); }
function zoom(factor, x = frame.x + frame.w/2, y = frame.y + frame.h/2) {
  const scale = Math.max(.008, Math.min(3, frame.w * factor / bounds.w)) * bounds.w / frame.w;
  frame = {x:x+(frame.x-x)*scale, y:y+(frame.y-y)*scale, w:frame.w*scale, h:frame.h*scale};
  view();
}
$("fit").onclick = fit;
$("plus").onclick = () => zoom(.78);
$("minus").onclick = () => zoom(1.28);
function point(e) {
  if (!board) return new DOMPoint(e.clientX,e.clientY).matrixTransform(svg.getScreenCTM().inverse());
  const rect=pcb.getBoundingClientRect(),cam=camera(frame,rect.width,rect.height);
  return {x:cam.x+(e.clientX-rect.left)/cam.scale,y:cam.y+(e.clientY-rect.top)/cam.scale,tol:3/cam.scale};
}
let drag;
for (const surface of [svg,pcb]) {
  surface.onwheel = e => {
    e.preventDefault();
    const p = point(e);
    zoom(e.deltaY < 0 ? .85 : 1.18,p.x,p.y);
  };
  surface.onpointerdown = e => {
    drag = {p:point(e), moved:false};
    surface.setPointerCapture(e.pointerId);
  };
  surface.onpointermove = e => {
    if (!drag) return;
    const p = point(e), dx = drag.p.x-p.x, dy = drag.p.y-p.y;
    if (Math.hypot(dx,dy) < frame.w / 250 && !drag.moved) return;
    drag.moved = true;
    frame.x += dx; frame.y += dy; view();
  };
  surface.onpointerup = () => {
    if (drag && !drag.moved && board && !edaView) {
      const {x,y,tol}=drag.p;
      choose(renderer.pick(x,y,tol) || "");
    }
    drag=null;
  };
  surface.onpointercancel = () => drag = null;
}

function showTab(tab) {
  $("details").hidden=tab==="propertyPanel" || tab==="reviewPanel";
  if (tab==="propertyPanel") showProperties();
  for (const b of all("[data-tab]")) {
    const active=b.dataset.tab===tab;
    b.setAttribute("aria-pressed",String(active));
    $(b.dataset.tab).hidden=!active;
  }
}
function showProperties() {
  const c=chosen.startsWith("c:") && board?.components.find(c=>c.id===chosen.slice(2));
  const panel=$("propertyPanel");
  panel.innerHTML=propertyMarkup(viewer,c);
  if (!c?.properties) return;
  const picker=$("silkColor");
  function change(color) {
    setSilkColor(viewer,c.id,color);
    const display=color ?? c.properties.location.silkColor;
    picker.value=display || "#000000";
    picker.nextElementSibling.textContent=display || "未提供";
    edaView=false;
    draw();
  }
  picker.oninput=()=>change(picker.value);
  $("resetSilk").onclick=()=>change();
  $("editInChat").onclick=()=>{
    bench.close();
    prompt.value="把 "+ref(c)+" ";
    input();
    prompt.focus();
  };
}
for (const b of all("[data-tab]")) b.onclick=()=>{showTab(b.dataset.tab);if(b.dataset.tab==="catalog") draw();};

function updatePanels() {
  if (!board?.pcbCount) return;
  for (const b of all("[data-group]")) b.setAttribute("aria-pressed",String(viewer.group===b.dataset.group));
  const scroll=$("copperBar").scrollLeft;
  $("copperBar").innerHTML=copperMarkup(viewer,board.stackup);
  $("copperBar").scrollLeft=scroll;
  const stackScroll=$("layerPanel").querySelector(".stack")?.scrollTop ?? 0;
  $("layerPanel").innerHTML=layerMarkup(viewer,board);
  $("layerPanel").querySelector(".stack").scrollTop=stackScroll;
  $("filterPanel").innerHTML=filterMarkup(viewer);
  for (const input of all("[data-mixed]")) input.indeterminate=true;
}
function refreshViewer() {
  edaView=false;
  updatePanels();
  draw();
}
function isolate(net) {
  viewer.net=net;
  chosen=$("search").value="";
  if (!$("propertyPanel").hidden) showProperties();
  edaView=false;
  draw();
}
$("netOnly").onchange=e=>isolate(e.target.value);
$("isolateSelected").onclick=()=>isolate(chosen.slice(2));
$("exitIsolation").onclick=()=>isolate("");
$("keepReference").onchange=e=>{viewer.keepReference=e.target.checked;draw();};
bench.oncancel=e=>{
  if (viewer.net) {e.preventDefault();isolate("");}
};
bench.addEventListener("click",e=>{
  const b=e.target.closest("button");
  if (!b) return;
  const {group,solo,layer,focus,eye}=b.dataset;
  if (group) setLayerView(viewer,group);
  else if (solo) setLayerView(viewer,"all",viewer.solo===+solo ? 0 : +solo);
  else if (b.id==="showLayers") setLayerView(viewer);
  else if (b.id==="resetViewer") {
    viewer=createViewer(board);
    chosen=$("search").value="";
  } else if (layer) {
    if (!layerVisible(viewer,+layer)) {
      viewer.solo=0;
      viewer.group="all";
      viewer.hiddenLayers.delete(+layer);
    } else viewer.hiddenLayers.add(+layer);
    if (viewer.focus===+layer) viewer.focus=0;
  } else if (focus) {
    viewer.group="all";
    viewer.solo=0;
    viewer.hiddenLayers.delete(+focus);
    viewer.focus=viewer.focus===+focus ? 0 : +focus;
  } else if (eye) toggleFilter(viewer,eye);
  else return;
  refreshViewer();
});
$("layerPanel").onchange=e=>{viewer.showEmpty=e.target.checked;updatePanels();};
$("filterPanel").onchange=e=>{
  toggleFilter(viewer,e.target.dataset.select,true);
  refreshViewer();
};

function choose(pick, locate = false) {
  edaView=false;
  chosen = !locate && chosen===pick && !(board?.pcbCount && pick.startsWith("c:")) ? "" : pick;
  $("search").value = "";
  if (chosen.startsWith("n:")) mode="nets";
  if (chosen.startsWith("c:")) mode="parts";
  if (board?.pcbCount && !locate && chosen.startsWith("c:")) showTab("propertyPanel");
  else if (!$("propertyPanel").hidden && chosen.startsWith("n:")) showTab("catalog");
  else if (!$("propertyPanel").hidden) showProperties();
  if (locate) {
    viewer.net="";
    setLayerView(viewer);
    updatePanels();
    fit();
  }
  draw();
}
$("records").onclick = e => {
  const action=e.target.closest("[data-isolate]");
  if (action) return isolate(action.dataset.isolate);
  const row = e.target.closest("[data-pick]");
  if (row) choose(row.dataset.pick,true);
};
$("records").onkeydown = e => { if (e.key === "Enter" && e.target.matches("tr")) e.target.click(); };
for (const id of ["parts","nets"]) $(id).onclick = () => {mode = id; choose("");};
$("search").oninput = () => { edaView=false; chosen = ""; draw(); };

let previewView="hero", showLimit=false;
all("[data-view]").forEach(b=>b.onclick=()=>{ previewView=b.dataset.view; draw(true); });
all(".limit").forEach(b=>b.onclick=()=>{ showLimit=!showLimit; draw(true); });
function sampleMarkup() {
  const {width:w,height:h}=order.boardMm, free=showLimit ? 100 : 0;
  const span=Math.max(w,h,free), unit=span/100, margin=unit*12;
  const x=w/2, y=h/2, depth=Math.min(order.thicknessMm*1.25,unit*5);
  const [light,dark,top,bottom,ink]=info.selected.solderMaskColor.palette;
  const metal=info.selected.surfaceFinish.palette;
  const inset=Math.min(4,w/7,h/7), radius=Math.min(1.6,inset*.42);
  const rect=(color,dy=0)=>`<rect x="${dy*.3}" y="${dy}" width="${w}" height="${h}" rx="${inset*.36}" fill="${color}"/>`;
  const outside=Math.max(w,h)>100;
  const fw=Math.max(w,free), fh=Math.max(h,free);
  bounds={x:x-fw/2-margin,y:y-fh/2-margin,w:fw+2*margin,h:fh+2*margin};
  const plate=Math.min(w/16,h/5,span*.055);
  const ruler=(length,offset)=>`<path d="M0 0h${length}M0 ${-unit*1.6}v${3.2*unit}M${length} ${-unit*1.6}v${3.2*unit}" stroke="currentColor" stroke-width="${unit*.32}"/>
    <text x="${length/2}" y="${offset}" fill="currentColor" font-size="${unit*4.9}">${length} mm</text>`;
  return `<defs>
    <linearGradient id="coat" x2=".75" y2="1"><stop stop-color="${top}"/><stop offset=".3" stop-color="${light}"/><stop offset="1" stop-color="${dark}"/></linearGradient>
    <linearGradient id="metal" x2=".6" y2=".9">${metal.map((v,i)=>'<stop offset="'+i/3+'" stop-color="'+v+'"/>').join("")}</linearGradient>
    <pattern id="weave" width=".7" height=".7" patternUnits="userSpaceOnUse" patternTransform="rotate(35)">
      <path d="M0 0H.7M0 0V.7" stroke="white" stroke-opacity=".12" stroke-width=".13"/></pattern>
    </defs>
    <g text-anchor="middle" font-weight="500">
    ${rect(bottom,depth+.22)}${rect("#987242",depth*.85)}${rect("#e2c88b",depth*.56)}
    ${rect("url(#coat)")}${rect("url(#weave)")}
    <rect x="${inset/2}" y="${inset/2}" width="${w-inset}" height="${h-inset}" rx=".8" fill="none" stroke="${ink}" stroke-width=".18" stroke-dasharray="1 .8" opacity=".62"/>
    ${[0,1,2,3].map(i=>`<g transform="translate(${i%2?inset:w-inset} ${i<2?inset:h-inset})">
      <circle r="${radius*1.57}" fill="url(#metal)" stroke="${metal[3]}" stroke-width=".16"/>
      <circle r="${radius}" fill="#152531" stroke="${metal[3]}" stroke-width=".2"/>
      <circle cy=".35" r="${radius*.84}" fill="#617784"/></g>`).join("")}
    <g transform="translate(${x} ${y})" font-size="${plate}" fill="${ink}">
      <text y="${-plate*.22}" font-weight="650">${w} × ${h} mm</text>
      <text y="${plate*.95}" font-size="${plate*.77}">${order.layers} 层铜箔</text>
      ${order.silkscreenMode==="color" ? ["#18cef2","#fd6096","#ffdb39"].map((c,i)=>`<circle fill="${c}" cx="${(i-1)*plate*.75}" cy="${-plate*1.65}" r="${plate*.31}"/>`).join("") : ""}
    </g>
    <g color="${outside?"#ffc365":"#d0e6ed"}">
      ${showLimit ? `<rect x="${x-50}" y="${y-50}" width="100" height="100" fill="none" stroke="currentColor" stroke-width="${unit*.55}" stroke-dasharray="2 1.4"/>` : ""}
      <g transform="translate(0 ${y-fh/2-unit*3.2})">${ruler(w,-unit*2)}</g>
      <g transform="translate(${x-fw/2-unit*3.2} ${h}) rotate(-90)">${ruler(h,-unit*2)}</g>
    </g></g>`;
}
function emptyPreview(reset) {
  $("benchTitle").textContent="PCB 工作台";
  const hero=previewView==="hero";
  bounds={x:0,y:0,w:1300,h:930};
  const markup=hero ? `<ellipse cx="682" cy="751" rx="444" ry="64" fill="#0a312a" opacity=".23" filter="url(#shadow)"/>
    <defs><filter id="shadow" x="-50%" y="-150%" width="200%" height="400%"><feGaussianBlur stdDeviation="43"/></filter></defs>
    <image x="35" y="12" width="1230" height="860" href="/assets/pcb-hero-rgba.png"/>` : sampleMarkup();
  if (reset || !frame) fit();
  svg.innerHTML=markup;
  $("sampleThumb").innerHTML=markup.replace(/(id="|url\(#)(coat|metal|weave|shadow)(?=[")])/g,"$1mini-$2");
  $("sampleThumb").setAttribute("viewBox",[bounds.x,bounds.y,bounds.w,bounds.h].join(" "));
  $("previewTitle").textContent="预览";
  const summary=boardSummary(order.boardMm,order.layers);
  $("boardName").textContent=$("caption").textContent=hero ? "3D 实物参考 · LaserTimer-555" :
    showLimit ? "100 × 100 mm 参考框" : summary;
  $("selection").textContent=hero ? "示例板仅供实物参考，未生成新电路。" : "M3 安装孔仅供参考。";
  $("processInfo").textContent=summary;
  all(".colorBadge").forEach(el=>el.hidden=hero || order.silkscreenMode!=="color");
}
function previewNote() {
  return (board.pours.length ? "铺铜仅示意边界，不含避让计算。" : "未识别到可显示的铺铜边界。")+
    (board.positionBoxes.length ? "虚线框仅表示焊盘推算的器件位置。" : "");
}
function draw(reset = false) {
  renderControls();
  all(".views").forEach(e=>e.hidden=!!board);
  all("[data-view]").forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.view===previewView)));
  all(".limit").forEach(b=>{
    b.hidden=previewView!=="sample";
    b.setAttribute("aria-pressed",String(showLimit));
  });
  for (const id of ["sampleThumb","canvas"]) $(id).classList.toggle("hero",!board && previewView==="hero");
  document.querySelector(".toolbar").hidden=!board?.pcbCount;
  $("isolation").hidden=!viewer.net || edaView;
  $("netOnly").value=viewer.net;
  $("keepReference").checked=viewer.keepReference;
  $("isolateSelected").hidden=!!board?.schematic || !chosen.startsWith("n:") || !!viewer.net || edaView;
  if (viewer.net) $("isolatedNet").textContent="正在只看："+viewer.net+"（"+board.graph.nets[viewer.net].length+" 个端点）";
  pcb.hidden=$("thumb").hidden=!board;
  svg.toggleAttribute("hidden",!!board);
  $("sampleThumb").toggleAttribute("hidden",!!board);
  for (const el of [$("canvas"),$("thumb")]) el.classList.toggle("sch",!!board?.schematic);
  if (!board) {renderer.update(null);return emptyPreview(reset);}
  const {components, graph, pads} = board;
  const q = $("search").value.trim().toLowerCase();
  const parts = !q ? components : components.filter(c=>[ref(c),c.deviceName,c.footprintName].some(v=>matches(v,q)));
  const nets = $("catalog").hidden && !q ? [] : Object.keys(graph.nets).filter(n=>matches(n,q));
  if (q && (!parts.length || !nets.length)) mode = parts.length ? "parts" : "nets";
  for (const id of ["parts","nets"]) $(id).setAttribute("aria-pressed", String(id === mode));
  const list = $("records"), scroll = list.scrollTop;
  const limited = (mode === "parts" ? parts : nets).length > 1000;
  if (!$("catalog").hidden) list.innerHTML = (limited ? empty("仅列出前 1000 项，请搜索缩小范围。") : "") +
    (mode === "parts" ? table(["位号","零件","封装"], parts.slice(0,1000).map(c=>({pick:"c:"+c.id,cells:[ref(c),c.deviceName,c.footprintName || c.footprint]}))) :
    table(["网络","端点",""], nets.slice(0,1000).map(n=>({pick:"n:"+n,net:board.schematic?undefined:n,cells:[n,board.schematic?"—":graph.nets[n].length]}))));
  list.scrollTop = reset ? 0 : scroll;

  const focus = new Set(chosen ? [chosen] : viewer.net ? [] : q ? [...parts.map(c=>"c:"+c.id),...nets.map(n=>"n:"+n)] : []);
  bounds=renderer.update(board,{viewer,focus,search:q,order,info,image:edaView?edaImage:null});
  if (reset || !frame) fit(); else view();
  $("previewTitle").textContent=board.schematic?"原理图预览":board.pcbCount?"PCB 预览":"文档摘要";
  $("boardName").textContent=[board.boardName,board.documentName].filter(Boolean).join(" · ") || board.name;
  $("benchTitle").textContent=board.schematic?"原理图 · 只读":board.pcbCount?"PCB 工作台":"文档摘要";
  const selected = chosen.startsWith("c:") ? components.find(c=>c.id===chosen.slice(2)) : null;
  if (!board.pcbCount) {
    $("caption").textContent=$("boardName").textContent+" · "+components.length+" 个器件";
    $("selection").textContent=selected ? [ref(selected),selected.deviceName].filter(Boolean).join(" · ") :
      chosen.startsWith("n:")?"高亮网络 · "+chosen.slice(2):chosen.startsWith("w:")?"已高亮未命名线组":board.previewHint;
    $("processInfo").textContent=board.schematic?"滚轮缩放 · 拖动平移 · 点击导线高亮 · 搜索位号":"从工程树选择原理图图页";
    all(".colorBadge").forEach(el=>el.hidden=true);
    return;
  }
  const missing=board.pads.filter(p=>p.componentId!==null && !Number.isFinite(p.x)).length;
  $("caption").textContent=board.estimatedBoardMm ?
    "当前板 "+boardSummary(board.estimatedBoardMm,board.stackup.filter(l=>l.kind==="copper").length) :
    $("boardName").textContent+" · "+board.traces.length+" 段走线";
  all(".colorBadge").forEach(el=>el.hidden = order.silkscreenMode!=="color");
  $("processInfo").textContent = boardSummary(board.estimatedBoardMm,board.stackup.filter(l=>l.kind==="copper").length);
  const incomplete=!board.objectCounts.outlines || board.outlinePaths.some(p=>!p);
  const connected = selected && pads.filter(p=>p.componentId===selected.id && p.net).map(p=>p.net);
  $("selection").textContent = board.components.length+" 个器件 · "+board.traces.length+" 段走线 · "+graph.summary.netCount+" 个网络 · " +
    (missing ? board.pads.length+" 条焊盘记录中 "+missing+" 条无匹配几何 · " : "") + (incomplete ? "板框缺失或无法完整绘制 · " : "") +
    (selected ? [ref(selected),selected.deviceName,selected.footprintName,...new Set(connected)].filter(Boolean).join(" · ") :
    chosen.startsWith("h:") ? "安装孔" :
    chosen.startsWith("o:") ? objectNames[chosen.slice(2)] :
    chosen.startsWith("n:") ? "高亮网络 · "+chosen.slice(2)+" · "+endpoints(graph.nets[chosen.slice(2)]) :
    viewer.net ? viewer.net+" · "+(endpoints(graph.nets[viewer.net]) || "无焊盘端点") :
    "滚轮缩放 · 拖动平移 · 点击高亮。"+previewNote());
  if (edaView) {
    $("caption").textContent="嘉立创 EDA 真实渲染";
    $("selection").textContent="嘉立创 EDA 真实渲染 · 工程 3D 快照。可缩放和平移，切换图层或选中器件返回 2D。";
  } else if (edaError && !chosen && !viewer.net) {
    $("selection").textContent=edaError;
    if (desktop && !board.readOnly) {
      const open=document.createElement("button");
      open.textContent="点此在嘉立创 EDA 中查看真 3D";
      open.onclick=openEda;
      $("selection").append(open);
    }
  }
}

function checkSummary(report) {
  const count = checks => checks.reduce((sum,c) => sum + (c.problems?.length || 0), 0);
  const erc = report.erc, drc = report.drc;
  const total = count([...erc,drc]);
  const missing = !erc.length || erc.some(c => c.error) || !report.sync.ok || drc.error;
  const chip = missing ? "检查未完成" : "ERC "+count(erc)+" · 同步成功 · DRC "+count([drc])+" 问题";
  const result = missing ? "未完成" : "发现 " + total + " 个问题";
  const issues = checks => checks.find(c=>c.error)?.error || count(checks) + " 条问题";
  const text = (missing ? "检查未完成。" : "检查完成：" + result + "。") +
    "\n原理图（ERC）" + (erc.length ? issues(erc) : "未找到可检查的页面") +
    "\n网表同步" + (report.sync.ok ? "成功" : report.sync.error || "未完成") + "\n电路板（DRC）" + issues([drc]) +
    (missing ? "\n检查不完整，暂时无法判断能否制作。" : total ? "\n请在技术详情中核对问题后再决定是否制作。" : "\n本次检查未发现问题，制作前还需核对器件和工厂要求。");
  const brief = "ERC "+(erc.length ? issues(erc) : "未检查")+" · 网表同步"+
    (report.sync.ok ? "成功" : report.sync.error || "未完成")+" · DRC "+issues([drc]);
  return {chip,text,brief,warning:missing || total};
}
let simReport, simError;
function canRun(...commands) {
  return cliInfo?.connected && commands.every(cmd=>cliInfo.commands?.[cmd]);
}
const drcAvailable = () => canRun("open","invoke","session.list","session.close");
const drcHint = () => autoDrcHint(board,$("autoDrc").checked,drcAvailable());
function metrics() {
  renderControls();
  const checking = checks.busy("drc"), simulating = checks.busy("simulate");
  document.querySelector(".metrics").hidden = !board;
  revisionControls();
  $("inventory").textContent = board ? board.components.length+" 器件 · 清单" : "";
  const summary = checkReport && checkSummary(checkReport);
  $("checkChip").textContent = checking ? "DRC 检查中" : checkError ? "DRC 未完成 · 重试" :
    summary ? summary.chip+" · 查看" : drcHint() || "检查 DRC";
  $("checkChip").title = checkError || summary?.text || (!drcAvailable() && cliInfo?.hint) || "在临时副本上运行 ERC、网表同步和 DRC";
  $("simChip").textContent = simulating ? "预检中" : simError ? "预检失败 · 重试" : simReport ? "预检 "+simReport.findings.length+" 提示 · 查看" : "仿真预检";
  $("simChip").title = simError || simReport?.summary || "模拟仿真与网表预检";
  $("drc").disabled = !board || board.readOnly || checking || rendering || !drcAvailable();
  $("checkChip").disabled = !checkReport && $("drc").disabled;
  $("simChip").disabled = $("simulate").disabled = !board?.pcbCount || simulating;
  $("format").disabled = !board || board.readOnly || checks.busy("format") || !cliInfo?.commands?.["format.validate"];
  $("openEda").disabled = !board || board.readOnly || !desktop || opening || !canRun("open");
  $("openEda").title = board?.readOnly ? "当前导入只支持只读预览" : !desktop ? "请在桌面版中打开" : canRun("open") ? "受保护示例和 .epro2 仅打开临时副本" : cliInfo?.hint || "检测中";
  $("drc").title = board?.readOnly ? "请先另存为 .epro2 或 .eprj3 工程" : !board ? "请先打开已有工程" : $("drc").disabled ? cliInfo?.hint || "检测中" : "在临时副本中运行，原工程不变";
}
function locate(ref) {
  if (Object.hasOwn(board.graph.nets,ref)) return "n:"+ref;
  const part = board.components.find(c=>c.id===ref || c.designator?.trim()===ref);
  return part ? "c:"+part.id : "";
}
function showFindings() {
  $("engine").textContent = "仿真用于排查风险，不能代替 ERC、DRC 和实物验证。";
  $("findings").innerHTML = simReport.findings.map(f=>`<article class="${escape(f.severity)}">
    <strong>${{error:"错误",warning:"提醒",info:"提示"}[f.severity]} · ${escape(f.title)}</strong>
    <p>${escape(f.detail)}</p><p>${escape(f.suggestion)}</p>
    ${f.refs.map(r=>locate(r) ? '<button data-pick="'+escape(locate(r))+'">'+escape(r)+'</button>' : "").join("")}</article>`).join("") || empty("本次网表预检未发现问题。");
  $("findings").prepend(postBuildCard({simulation:simReport},true));
  show("preflight");
}
$("findings").onclick = e => {
  const pick = e.target.closest("[data-pick]")?.dataset.pick;
  if (pick) { drawer.close(); openBench(); choose(pick,true); }
};
// 后台检查只请求一次，不创建对话进度框，也不抢占工作台焦点。
async function background(path,data,signal) {
  const response = await fetch("/api/project/"+path,{signal,method:"POST",
    headers:{"Content-Type":"application/json"},body:JSON.stringify({...data,automatic:true})});
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "本地检查服务不可用");
  return result;
}
function simulate(automatic=false) {
  if (!board?.pcbCount || checks.busy("simulate")) return;
  const data = {projectDir:board.projectDir,pcbUuid:board.uuid};
  if (!automatic) { bench.close(); drawer.close(); }
  simReport = simError = undefined;
  return checks.run("simulate",signal=>automatic ? background("simulate",data,signal) :
    stream("project/simulate-stream",data,signal), report=>{
    simReport = report;
    if (automatic) return;
    say(report.engineLabel+" · "+report.summary+"。网表预检 "+report.findings.length+" 条提示。");
    showFindings();
  },error=>{
    simError = error.message;
    if (!automatic) failure(error);
  },metrics);
}
$("simulate").onclick = $("rerun").onclick = () => simulate();
$("simChip").onclick = () => simReport ? showFindings() : simulate();
$("inventory").onclick = () => show("bom");
$("checkChip").onclick = () => checkReport ? show("technical") : check(false);
function reports() {
  $("reports").innerHTML = [
    buildReport && details("建板及独立核验",buildReport),
    wish && details("WishSpec JSON",wish.spec),
    details("板子规格与工艺",order),
    wish?.blocked && details("需求检查",wish.reasons),
    board && details("工程统计",board.kpi),
    board?.legacyDocuments?.length && details("V2 文档目录",board.legacyDocuments),
    formatError && details("格式校验未完成",formatError),
    checkError && details("副本检查未完成",checkError),
    simError && details("网表预检未完成",simError),
    formatReport && details("格式校验明细",formatReport),
    checkReport && details("原理图 ERC",checkReport.erc),
    checkReport && details("网表同步",checkReport.sync),
    checkReport && details("电路板 DRC",checkReport.drc),
    cliInfo && details("嘉立创 EDA "+(cliInfo.version || "版本未知")+" · "+cliInfo.hint,cliInfo),
  ].filter(Boolean).join("");
  if (buildReport?.qualityReview) $("reports").prepend(reviewCard(buildReport.qualityReview));
}
function check(format,automatic=false) {
  const key = format ? "format" : "drc";
  if (!board || checks.busy(key)) return;
  if (!automatic && $(key).disabled) return notify(cliInfo?.hint || "正在检测嘉立创 EDA。");
  const input = {projectDir:board.projectDir};
  if (format) {
    formatReport = formatError = undefined;
    $("formatSummary").textContent = "正在逐个校验文件…";
  } else {
    checkReport = checkError = undefined;
    if (!automatic) bench.close();
  }
  const done = format ? startWork("正在校验工程文件") : () => {};
  return checks.run(key,signal=>format ? api("project/format-validate",input) :
    automatic ? background("drc-copy",input,signal) : stream("project/drc-stream",input,signal),data=>{
    if (format) {
      formatReport = data;
      const text = data.files.length + " 个文件" + (data.ok ? "格式校验通过。" : "中有文件未通过格式校验。") + "文件格式不能代替电路检查。";
      $("formatSummary").textContent = text;
      if (!drawer.open) say(text);
    } else {
      checkReport = data;
      if (!automatic) say(checkSummary(data).text);
    }
  },error=>{
    const message = "这次检查未完成。"+error.message;
    if (format) {
      formatError = error.message;
      $("formatSummary").textContent = "";
    } else checkError = error.message;
    if (!automatic) failure(error,message);
  },()=>{ metrics(); reports(); }).finally(done);
}
$("drc").onclick = () => check(false);
$("format").onclick = () => check(true);

function revisionControls(){
  const available=board?.pcbCount===1 && !board.schematic;
  for(const b of all("[data-parts-edit],[data-compare]")){
    b.disabled=!available || sending || restoringChat || b.hasAttribute("data-parts-edit") && !!board?.readOnly;
  }
}
installRevisions({
  api,current:()=>board,pick:desktop?()=>desktop.pickProjectDir(true):undefined,
  insert:text=>{
    if(bench.open)bench.close();
    prompt.value=prompt.value.trim()?prompt.value.trim()+"；"+text:text;
    prompt.dispatchEvent(new Event("input"));
    prompt.focus();
  }
});
updateOrder();
resetProject();
input();
refreshRecent();
renderChats();
$("demo").checked = new URLSearchParams(location.search).get("demo") === "1";
$("samples").hidden = !$("demo").checked;
connect();
