import {canvasRenderer,camera} from "./canvas.js";
import {pcbOrderSchema,readOrder,orderInfo} from "./pcbOrderSchema.js";
import {escapeHtml as escape, renderMarkdown} from "./markdown.js";
import {createViewer, setLayerView, layerVisible, toggleFilter, objectNames, layerMarkup, filterMarkup, copperMarkup} from "./viewer.js";
const $ = id => document.getElementById(id);
const desktop = window.circuitguard;
const icons = {
  logo: "M12 2 21 5.5V12Q21 18 12 22Q3 18 3 12V5.5ZM8 9.5V13L12 16V21M16 9.5V13L12 16M12 6V11M7 8.5a1 1 0 1 0 2 0a1 1 0 1 0-2 0M15 8.5a1 1 0 1 0 2 0a1 1 0 1 0-2 0M11 12a1 1 0 1 0 2 0a1 1 0 1 0-2 0",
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
  for (const pause of [0, 200, 500]) {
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
const elapsed = ms => ms < 1000 ? (ms < 1 ? ms.toFixed(2) : Math.round(ms))+" ms" : (ms/1000).toFixed(2)+" s";
async function stream(path,data,signal) {
  const box = document.createElement("details"), title = document.createElement("summary");
  box.className = "progress";
  box.open = true;
  title.textContent = "思考与执行进度";
  box.append(title);
  $("welcome").hidden = true;
  $("messages").append(box);
  const started = performance.now();
  let count = 0, row, result, failed = false, since;
  const timer = setInterval(()=>{
    if (row) row.lastChild.textContent = elapsed(performance.now()-since);
  },100);
  try {
    const response = await fetch("/api/"+path+(signal ? "" : "-stream"),{signal,
      method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(data),
    });
    if (!response.ok) throw new Error((await response.json()).error);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += chunk.value;
      const frames = buffer.split("\n\n");
      buffer = frames.pop();
      for (const frame of frames) {
        const [type,payload] = frame.split("\n");
        const event = JSON.parse(payload.slice(6));
        if (type==="event: elapsed") continue;
        if (type==="event: error") throw new Error(event.error);
        if (type==="event: result") { result = event; continue; }
        if (event.status==="start") {
          since = performance.now();
          row = document.createElement("div");
          row.className = "running";
          row.append(event.step,document.createElement("small"));
          box.append(row);
          count++;
        } else if (row) {
          row.className = event.status;
          failed ||= event.status==="failed";
          row.firstChild.textContent = event.step+(event.summary ? " · "+event.summary : "");
          row.lastChild.textContent = elapsed(event.durationMs);
          row = null;
        }
        if (box.isConnected) $("chat").scrollTop = $("chat").scrollHeight;
      }
    }
    if (!result) throw new Error("进度流提前断开，请重新检查。");
    return result;
  } finally {
    clearInterval(timer);
    if (row) row.className = "failed";
    box.open = false;
    title.textContent = (failed || !result ? "执行未完成 · " : "已思考 ")+count+" 步 · "+elapsed(performance.now()-started);
  }
}

const api = (path, data) => request("/api/" + path, data);
async function doctor() {
  const button = $("doctor");
  if (button.disabled) return;
  button.disabled = true;
  button.className = "";
  $("status").textContent = "检测中";
  try {
    cliInfo = desktop ? await desktop.getDesktopStatus() : (await api("cli/doctor")).value;
  } catch (error) { cliInfo = {hint:error.message}; }
  const online = cliInfo.status === "ok";
  button.className = online ? "online" : "offline";
  $("status").textContent = online ? "已连接" : cliInfo.found === false ? "未找到" :
    cliInfo.versionMatch === false ? "版本不符" : cliInfo.status === "timeout" ? "超时" :
    cliInfo.status === "degraded" ? "部分可用" : "未连接";
  button.title = (cliInfo.hint || "") + " 点击重新检测";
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
  if (e.key !== "Escape") return;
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
function say(text, user = false) {
  $("welcome").hidden = true;
  const message = document.createElement("div");
  message.className = user ? "message user" : "message";
  if (user) message.textContent = text;
  else message.innerHTML = '<i>' + icon("logo") + '</i><div class="markdown">' + renderMarkdown(text) + '</div>';
  $("messages").append(message);
  $("chat").scrollTop = $("chat").scrollHeight;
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
  "做一块 3.3 V 的 GPIO 实验板，60 × 40 mm，带直插 LED、按键和排针。",
  "设计一块 5 V 供电的 I²C EEPROM 存储扩展板，双层直插，50 × 35 mm，带排针和电阻。",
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
function connection(active,detail="") {
  const status = active ? "本地 GPT · "+(model() || $("model").placeholder) : "离线规则";
  $("gptStatus").textContent = status;
  $("gpt").className = active ? "online" : "offline";
  $("connection").textContent = "● "+status+(detail?" · "+detail:"");
}
async function probeGPT() {
  if (localMode()==="offline") return connection(false);
  try {
    const status = await api("chat/status");
    $("model").placeholder = status.model;
    if (localMode()==="gpt") connection(status.available,status.available?"CLI 就绪，发送时验证登录":"未找到 Codex");
  } catch { connection(false,"探测失败"); }
}
$("chatMode").onchange = $("model").onchange = () => {
  localStorage.setItem("cg.mode",localMode());
  localStorage.setItem("cg.model",model() || "");
  input();
  probeGPT();
};
$("stop").onclick = () => controller?.abort();
const chatData = () => ({mode:localMode(),model:model(),history:conversation.slice(-8),
  projectDir:board?.projectDir,pcbUuid:board?.uuid});
$("build").onclick = async event => {
  if (!event.isTrusted || sending || !designText || !updateOrder() || localMode()!=="gpt") return;
  const id = epoch;
  sending = true;
  controller = new AbortController();
  input();
  try {
    const result = await stream("project/build-from-wish",{...chatData(),text:designText,
      options:{order},confirmed:true},controller.signal);
    if (id!==epoch) return;
    say("已生成独立工程 "+result.projectDir+"\n本地网表、ERC、DRC 和焊盘核验完成，警告 "+result.warningCount+
      " 条。请继续使用官方副本检查，制作前复核引脚与封装。");
    await loadProject(result.projectDir);
    if (board?.projectDir===result.projectDir) {
      buildReport = result;
      openBench();
    }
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
let sending = false, speech;
function input() {
  prompt.style.height = "auto";
  prompt.style.height = prompt.scrollHeight + "px";
  $("build").hidden = sending || !designText || wish?.blocked || localMode()==="offline";
  $("stop").hidden = !sending || !controller;
  $("send").disabled = sending || !prompt.value.trim();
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
for (const group of new Set(pcbOrderSchema.map(f=>f.group))) {
  const section = document.createElement("fieldset");
  section.innerHTML = "<legend>"+escape(group)+"</legend>";
  for (const f of pcbOrderSchema.filter(f=>f.group===group)) {
    if (f.key==="boardMm") {
      for (const [key,label] of [["width","宽度"],["height","高度"]])
        section.insertAdjacentHTML("beforeend",'<label>'+label+' (mm)<input type="number" id="'+key+'" required step="any" value="'+f.initial[key]+'"></label>');
    } else {
      section.insertAdjacentHTML("beforeend",'<label>'+escape(f.label)+'<select id="'+escape(f.key)+'">'+
        f.choices.map(c=>'<option value="'+escape(c.value)+'"'+(c.value===f.initial ? " selected" : "")+'>'+escape(c.label)+'</option>').join("")+'</select></label>');
    }
  }
  fields.append(section);
}
function updateOrder() {
  const values = {boardMm:{width:$("width").valueAsNumber,height:$("height").valueAsNumber}};
  for (const f of pcbOrderSchema) if (f.choices) values[f.key] = f.choices[$(f.key).selectedIndex].value;
  try { order = readOrder(values); }
  catch (error) { $("sizeHint").textContent = error.message; $("brief").textContent = "请核对尺寸"; return false; }
  info = orderInfo(order);
  $("brief").textContent = info.summary;
  $("sizeHint").textContent = info.notes.join(" ");
  draw(!board);
  return true;
}
fields.oninput = () => { if (!board) previewView="sample"; updateOrder(); };
fields.onsubmit = e => e.preventDefault();
function applyOrder(patch) {
  for (const [key,value] of Object.entries(patch)) {
    if (key==="boardMm") {
      $("width").value = value.width;
      $("height").value = value.height;
    } else $(key).value = value;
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
async function plan(text, id) {
  if (!updateOrder()) {
    $("advanced").open = true;
    throw new Error($("sizeHint").textContent);
  }
  const options = {order};
  const original = text;
  // 追加零件时沿用上一轮已接受的需求，仍由同一解析器核对整条需求。
  if (wish && !wish.blocked && /^(?:请|帮我)?(?:再加|再来|加上|增加|还要|再装)/.test(text)) {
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
  const result = await stream("chat/stream",{...chatData(),text,options},controller.signal);
  if (id !== epoch) return;
  if (result.mode==="calculator") return say(result.answer);
  connection(result.mode==="gpt",result.reason);
  if (result.reason && localMode()==="gpt") say(result.reason+"，已回退到离线规则。");
  const patch = Object.keys(result.patch).length>0 && !result.isProcessQuestion;
  if (patch && JSON.stringify(options.order)===JSON.stringify(order)) {
    if (!board) previewView="sample";
    applyOrder(result.patch);
  }
  const specOnly = result.hits.length && !result.spec.modules.length && !result.spec.devices.length;
  if (specOnly && wish && !wish.blocked && !result.blocked)
    result.spec = {...wish.spec,order:result.order,boardMm:result.order.boardMm,layers:result.order.layers,voltage:result.spec.voltage};
  const response = result.answer || (result.blocked ? explain(result.reasons) :
    specOnly ? "已记录工艺偏好，工程文件保持不变。" : describe(result.spec));
  conversation.push("用户 "+original,"助手 "+response);
  conversation = conversation.slice(-8);
  if (!result.isProcessQuestion) {
    wish = result;
    if (!result.blocked && !specOnly && !/^(你好|您好|嗨|你能做什么|帮助)[？?！!。]*$/.test(original))
      designText = original;
  }
  say(response+(result.mode==="offline" && !result.answer ? "\n"+result.summary+"\n"+result.notes.join(" ") : ""));
  metrics();

}
async function send() {
  const text = prompt.value.trim(), id = epoch;
  if (!text || sending) return;
  stopSpeech();
  sending = true;
  prompt.value = "";
  input();
  say(text,true);
  try {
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
    await plan(text,id);
  } catch (error) {
    if (id !== epoch) return;
    if (error.name==="AbortError") return say("已停止生成。");
    if (!prompt.value) prompt.value = text;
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
let recent = [];
async function refreshRecent(dir) {
  try {
    if (desktop) {
      if (dir) await desktop.addRecentProject(dir);
      recent = await desktop.getRecentProjects();
    } else {
      if (!dir) recent = JSON.parse(localStorage.getItem("recent") || "[]");
      else {
        recent = [dir,...recent.filter(p => p !== dir)].slice(0,6);
        localStorage.setItem("recent", JSON.stringify(recent));
      }
    }
  } catch { /* 存储不可用不影响当前工程 */ }
  $("recent").innerHTML = recent.length ? "" : "<p>暂无最近工程</p>";
  for (const path of recent) {
    const button = document.createElement("button");
    button.innerHTML = '<i>' + icon("folder") + '</i><span>' + escape(projectName(path)) + '</span>';
    button.title = path;
    button.onclick = () => loadProject(path);
    $("recent").append(button);
  }
}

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
  const sidebarFolder = folder.cloneNode(true);
  sidebarFolder.onclick = folder.onclick;
  $("sidebar").querySelector("[data-open]").after(sidebarFolder);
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

function resetProject(data) {
  edaView=false;
  edaImage=undefined;
  edaError="";
  controller?.abort();
  designText="";
  conversation=[];
  buildReport=undefined;
  previewView="hero";
  $("build").hidden=true;
  board = data;
  wish = checkReport = formatReport = checkError = formatError = undefined;
  $("title").textContent = board?.name || "新设计";
  $("project").value = board?.projectDir || "";
  $("search").value = chosen = "";
  simReport = undefined;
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
  if (board) {
    $("source").textContent = (board.importLabel ? board.importLabel+" · " : "")+board.source + (board.pcbCount ? " · "+board.boardName+" · "+board.documentName : "")+
      " · "+(board.previewHint || previewNote());
  }
  draw(true);
  metrics();
}
$("new").onclick = () => {
  epoch++;
  panels();
  stopSpeech();
  $("messages").replaceChildren();
  $("welcome").hidden = false;
  $("options").reset();
  updateOrder();
  $("advanced").open = false;
  resetProject();
  prompt.value = "";
  input();
  prompt.focus();
};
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
async function loadProject(projectDir, pcbUuid, schPageUuid) {
  panels();
  controller?.abort();
  const id = ++epoch;
  const done = startWork("正在读取工程和电路板布局");
  $("load").disabled = true;
  $("panelStatus").textContent = "";
  try {
    let data = await api(schPageUuid?"project/inspect-sch":"project/inspect",{projectDir,pcbUuid,schPageUuid,compact:true});
    if (!data.pcbCount && !data.schematic && data.tree?.boards.some(b=>b.schematics.some(s=>s.pages.length)))
      data=await api("project/inspect-sch",{projectDir});
    if (id !== epoch) return;
    drawer.close();
    resetProject(data);
    if (pcbUuid || schPageUuid) return;
    refreshRecent(data.projectDir);
    say((data.importLabel ? data.importLabel+" · " : "")+"已打开「" + data.name + "」，有 " + data.components.length + " 个零件。"+
      (data.pcbCount>1 ? "当前 "+data.boardName+" · "+data.documentName+"，可在工作台切换。" : "")+
      (data.previewHint || "可以检查电路或导出零件清单。"));
  } catch (error) {
    if (id === epoch) {

      failure(error);
    }
  } finally {
    done();
    $("load").disabled = false;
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
    button.disabled=rendering || checking || !!board?.readOnly;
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
  for (const b of all("[data-tab]")) {
    const active=b.dataset.tab===tab;
    b.setAttribute("aria-pressed",String(active));
    $(b.dataset.tab).hidden=!active;
  }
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
  chosen = !locate && chosen===pick ? "" : pick;
  $("search").value = "";
  if (chosen.startsWith("n:")) mode="nets";
  if (chosen.startsWith("c:")) mode="parts";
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
  const finish=order.surfaceFinish==="enig" ? "ENIG" : order.surfaceFinish==="osp" ? "OSP" : "HASL";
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
      <text y="${plate*.95}" font-size="${plate*.77}">${order.layers}L · ${order.thicknessMm} mm · ${finish}</text>
      <text y="${plate*2}" font-size="${plate*.58}">${info.selected.viaProcess.label} · FR-4</text>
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
  $("boardName").textContent=$("caption").textContent=hero ? "3D 实物参考 · LaserTimer-555" :
    showLimit ? "100×100 mm · 嘉立创免费打样参考" : info.summary;
  $("selection").textContent=hero ? "示例板仅供实物参考，未生成新电路。" : "FR-4 工艺示意 · M3 安装孔仅供参考。100² 可切换免费打样参考框。";
  $("processInfo").textContent=[info.summary,...info.notes].join(" ");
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

  const focus = new Set(viewer.net ? [] : chosen ? [chosen] : q ? [...parts.map(c=>"c:"+c.id),...nets.map(n=>"n:"+n)] : []);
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
  $("caption").textContent=$("boardName").textContent+" · "+board.traces.length+" 段走线";
  all(".colorBadge").forEach(el=>el.hidden = order.silkscreenMode!=="color");
  $("processInfo").textContent = [board.estimatedBoardMm && board.estimatedBoardMm.width+" × "+board.estimatedBoardMm.height+" mm",board.stackup.filter(l=>l.kind==="copper").length+" 层铜箔",info.selected.solderMaskColor.label,info.selected.surfaceFinish.label].filter(Boolean).join(" · ");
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
    $("processInfo").textContent="快照使用原工程设置，工艺偏好仅影响 2D 预览。";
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

let checking = false, validating = false;
function checkSummary(report) {
  const count = checks => checks.reduce((sum,c) => sum + (c.problems?.length || 0), 0);
  const erc = report.erc, drc = report.drc;
  const total = count([...erc,drc]);
  const missing = !erc.length || erc.some(c => c.error) || !report.sync.ok || drc.error;
  const result = missing ? "未完成" : "发现 " + total + " 个问题";
  const issues = checks => checks.find(c=>c.error)?.error || count(checks) + " 条问题";
  const text = (missing ? "检查未完成。" : "检查完成：" + result + "。") +
    "\n原理图（ERC）" + (erc.length ? issues(erc) : "未找到可检查的页面") +
    "\n网表同步" + (report.sync.ok ? "成功" : report.sync.error || "未完成") + "\n电路板（DRC）" + issues([drc]) +
    (missing ? "\n检查不完整，暂时无法判断能否制作。" : total ? "\n请在技术详情中核对问题后再决定是否制作。" : "\n本次检查未发现问题，制作前还需核对器件和工厂要求。");
  return {result,text,warning:missing || total};
}
let simReport, simulating = false;
function canRun(...commands) {
  return cliInfo?.connected && commands.every(cmd=>cliInfo.commands?.[cmd]);
}
function metrics() {
  renderControls();
  document.querySelector(".metrics").hidden = !board;
  $("inventory").textContent = board ? board.components.length+" 器件 · 清单" : "";
  $("checkChip").textContent = checking ? "DRC 检查中" : checkError || checkReport?.drc.error ? "DRC 重试" :
    checkReport ? "DRC "+checkReport.drc.problems.length+" 问题 · 查看" : "DRC 未检查 · 检查";
  $("simChip").textContent = simulating ? "预检中" : simReport ? "预检 "+simReport.findings.length+" 提示 · 查看" : "仿真预检";
  $("drc").disabled = !board || board.readOnly || checking || rendering || !canRun("open","invoke","session.list","session.close");
  $("checkChip").disabled = (!checkReport || !!checkReport.drc.error) && $("drc").disabled;
  $("simChip").disabled = $("simulate").disabled = !board?.pcbCount || simulating;
  $("format").disabled = !board || board.readOnly || validating || !cliInfo?.commands?.["format.validate"];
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
  $("engine").textContent = simReport.simulator.hint+" 仅检查网表，不代替 ERC 和 DRC。";
  $("findings").innerHTML = simReport.findings.map(f=>`<article class="${escape(f.severity)}">
    <strong>${{error:"错误",warning:"提醒",info:"提示"}[f.severity]} · ${escape(f.title)}</strong>
    <p>${escape(f.detail)}</p><p>${escape(f.suggestion)}</p>
    ${f.refs.map(r=>locate(r) ? '<button data-pick="'+escape(locate(r))+'">'+escape(r)+'</button>' : "").join("")}</article>`).join("") || empty("本次网表预检未发现问题。");
  show("preflight");
}
$("findings").onclick = e => {
  const pick = e.target.closest("[data-pick]")?.dataset.pick;
  if (pick) { drawer.close(); openBench(); choose(pick,true); }
};
async function simulate() {
  if (!board?.pcbCount || simulating) return;
  const current = board;
  bench.close();
  drawer.close();
  simulating = true;
  simReport = undefined;
  metrics();
  try {
    const report = await stream("project/simulate",{projectDir:current.projectDir,pcbUuid:current.uuid});
    if (current!==board) return;
    simReport = report;
    say("网表预检发现 "+report.findings.length+" 条提示。"+report.simulator.hint);
    showFindings();
  } catch (error) { if (current===board) failure(error); }
  finally { simulating = false; metrics(); }
}
$("simulate").onclick = $("rerun").onclick = simulate;
$("simChip").onclick = () => simReport ? showFindings() : simulate();
$("inventory").onclick = () => show("bom");
$("checkChip").onclick = () => checkReport && !checkReport.drc.error ? show("technical") : check(false);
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
    formatReport && details("格式校验明细",formatReport),
    checkReport && details("原理图 ERC",checkReport.erc),
    checkReport && details("网表同步",checkReport.sync),
    checkReport && details("电路板 DRC",checkReport.drc),
    cliInfo && details("嘉立创 EDA "+(cliInfo.version || "版本未知")+" · "+cliInfo.hint,cliInfo),
  ].filter(Boolean).join("");
}
async function check(format) {
  if (!board || (format ? validating : checking)) return;
  if ($(format ? "format" : "drc").disabled) return notify(cliInfo?.hint || "正在检测嘉立创 EDA。");
  const current = board;
  if (format) {
    validating = true;
    formatReport = formatError = undefined;
    $("formatSummary").textContent = "正在逐个校验文件…";
  } else {
    checking = true;
    checkReport = checkError = undefined;
  }
  if (!format) bench.close();
  const done = format ? startWork("正在校验工程文件") : () => {};
  metrics();
  reports();
  try {
    const data = format ? await api("project/format-validate",{projectDir:current.projectDir}) :
      await stream("project/drc",{projectDir:current.projectDir});
    if (board !== current) return;
    if (format) {
      formatReport = data;
      const text = data.files.length + " 个文件" + (data.ok ? "格式校验通过。" : "中有文件未通过格式校验。") + "文件格式不能代替电路检查。";
      $("formatSummary").textContent = text;
      if (!drawer.open) say(text);
    } else {
      checkReport = data;
      say(checkSummary(data).text);
    }
  } catch (error) {
    if (board !== current) return;
    const message = "这次检查未完成。"+error.message;
    if (format) {
      formatError = error.message;
      $("formatSummary").textContent = "";
    } else checkError = error.message;
    failure(error,message);
  } finally {
    done();
    if (format) validating = false;
    else checking = false;
    metrics();
    reports();
    if ($("offline").hidden) doctor();
  }
}
$("drc").onclick = () => check(false);
$("format").onclick = () => check(true);

updateOrder();
resetProject();
refreshRecent();
$("demo").checked = new URLSearchParams(location.search).get("demo") === "1";
$("samples").hidden = !$("demo").checked;
connect();
