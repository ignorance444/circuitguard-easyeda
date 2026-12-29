import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from "electron";
import { once } from "node:events";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { EdaManager } from "../dist/cli/edaManager.js";
import { listSessions, openProject } from "../dist/cli/lcedaCli.js";
import { archiveOpenError, createProjectCopy, isArchive } from "../dist/cli/projectCopy.js";
import { requireCliProject } from "../dist/parser/projectImporter.js";
import { createAppServer, projectPath } from "../dist/server/appServer.js";
import { defaultOutputRoot, validateOutputRoot } from "../dist/toolkit/eprj3Toolkit.js";

let window: BrowserWindow | undefined;
let shutdown: (() => Promise<void>) | undefined;
let quitting = false;

async function openInEda(parent: BrowserWindow, input: unknown) {
  const dir = await requireCliProject(input);
  const archive = await isArchive(dir);
  const protectedPath = ["LaserTimer-555-V1","video-shoot"].some(folder => {
    const offset = relative(join("D:\\立创ai工具热身赛",folder), dir);
    return !isAbsolute(offset) && offset !== ".." && !offset.startsWith(".." + sep);
  });
  if (protectedPath || archive) {
    const { response } = await dialog.showMessageBox(parent, {
      type: "info", title: "打开工程副本", message: "仅允许在嘉立创 EDA 中打开独立副本",
      detail: "副本位于系统临时目录，关闭编辑会话后将清理。请将需要保留的修改另存到其他位置。",
      buttons: ["创建并打开副本", "取消"], defaultId: 1, cancelId: 1,
    });
    if (response !== 0) return null;
    const copy = await createProjectCopy(dir);
    let session: string | undefined;
    try {
      const opened = await openProject(copy.index, {headless:false});
      session = opened.value?.sessionId;
      if (!session) throw new Error("嘉立创 EDA 未返回会话 ID。");
      return copy.dir;
    } catch (error) {
      throw archive ? archiveOpenError(error) : error;
    } finally {
      // 可见编辑器仍需双向同步文件。只观察会话，不接管或关闭用户窗口。
      if (!session) await copy.cleanup();
      else void cleanupAfterEditing(session, copy.cleanup).catch(console.warn);
    }
  }
  const index = (await readdir(dir, { withFileTypes: true })).find(e => e.isFile() && /\.eprj3$/i.test(e.name));
  if (!index) throw new Error("未找到工程索引。");
  const opened = await openProject(join(dir, index.name), { headless: false });
  if (!opened.value?.sessionId) throw new Error("嘉立创 EDA 未返回会话 ID。");
  return dir;
}

async function cleanupAfterEditing(id: string, cleanup: () => Promise<void>) {
  for (;;) {
    await delay(10_000, undefined, {ref:false});
    const sessions = await listSessions().catch(() => null);
    if (Array.isArray(sessions?.value) && !sessions.value.some(s => s.sessionId === id && s.status !== "closed"))
      return cleanup();
  }
}

// 探测实际工作台，嘉立创 EDA 未安装也应能启动离线对话。
async function waitForWorkbench(url: string) {
  for (const pause of [0, 200, 500]) {
    if (pause) await delay(pause);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2500) });
      if (response.ok && (await response.text()).includes("CircuitGuard Studio")) return;
    } catch { /* 监听刚就绪时短暂重试 */ }
  }
  throw new Error("本地服务未连接，请重新启动 CircuitGuard Studio。");
}

async function start() {
  const data = app.getPath("userData");
  const manager = new EdaManager(join(data, "owned-sessions.json"));
  const server = createAppServer(manager);
  const recovery = manager.cleanup();
  shutdown = async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await recovery;
    await server.waitForCheck();
    await manager.cleanup();
  };
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("本机服务启动失败。");
  const url = "http://127.0.0.1:" + address.port + "/";
  await waitForWorkbench(url);
  Menu.setApplicationMenu(null);
  const win = window = new BrowserWindow({
    title: "CircuitGuard Studio", width: 1360, height: 880, minWidth: 1024, minHeight: 680,
    backgroundColor: "#F7F8FA", show: false, autoHideMenuBar: true,
    icon: join(app.getAppPath(), "build", "icon.ico"),
    webPreferences: { preload: join(__dirname, "preload.js"), contextIsolation: true,
      nodeIntegration: false, sandbox: true },
  });
  win.webContents.on("context-menu", (_event, params) => {
    const { isEditable, selectionText, editFlags } = params;
    if (!isEditable && !selectionText) return;
    const copy = { label: "复制", role: "copy" as const, enabled: editFlags.canCopy };
    const selectAll = { label: "全选", role: "selectAll" as const, enabled: editFlags.canSelectAll };
    Menu.buildFromTemplate(isEditable ? [
      { label: "剪切", role: "cut", enabled: editFlags.canCut },
      copy,
      { label: "粘贴", role: "paste", enabled: editFlags.canPaste },
      selectAll,
    ] : [copy, selectAll]).popup({ window: win });
  });
  win.webContents.setWindowOpenHandler(({url:href}) => {
    // 不允许子窗口。工程提供的外部地址须展示完整目标，由用户确认后才交给浏览器。
    if (/^https:\/\//i.test(href) && URL.canParse(href)) {
      const target=new URL(href);
      if (!target.username && !target.password) void dialog.showMessageBox(win,{
        type:"question",message:"在浏览器中打开外部链接？",detail:target.href,
        buttons:["取消","打开"],defaultId:0,cancelId:0,
      }).then(({response})=>response===1 ? shell.openExternal(target.href) : undefined).catch(console.warn);
    }
    return {action:"deny"};
  });
  win.webContents.on("will-navigate", event => event.preventDefault());
  win.webContents.session.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (wc !== win.webContents || permission !== "media" || details.requestingUrl !== url ||
        !details.isMainFrame || !("mediaTypes" in details) || details.mediaTypes?.join() !== "audio") return callback(false);
    void dialog.showMessageBox(win, {
      message: "允许使用麦克风进行语音输入吗？",
      detail: "语音识别由当前环境提供，可能需要联网。",
      buttons: ["允许", "取消"], defaultId: 1, cancelId: 1,
    }).then(result => callback(result.response === 0), () => callback(false));
  });
  win.once("ready-to-show", () => win.show());
  win.on("closed", () => { window = undefined; });

  const history = join(data, "recent-projects.json");
  let recent: string[] = [];
  if (existsSync(history)) {
    try {
      const paths = JSON.parse(readFileSync(history, "utf8"));
      if (Array.isArray(paths)) recent = paths.filter(p => typeof p === "string").slice(0, 6);
    } catch (error) { console.warn("无法读取最近工程。", error); }
  }
  const handle = (name: string, run: (arg: unknown) => unknown) => {
    ipcMain.handle(name, (event, arg) => {
      if (win.isDestroyed() || event.sender !== win.webContents ||
          event.senderFrame !== win.webContents.mainFrame || event.senderFrame.url !== url)
        throw new Error("拒绝未知页面的桌面请求。");
      return run(arg);
    });
  };
  const saveFile = join(data,"save-dir.json");
  const chatFile = join(data,"chats.json");
  function loadJson(path:string) {
    try { return JSON.parse(readFileSync(path,"utf8")); }
    catch { return undefined; }
  }
  const saved = loadJson(saveFile);
  let saveDir = typeof saved==="string" ? saved : defaultOutputRoot;
  handle("getSaveDir", () => saveDir);
  handle("pickSaveDir", async () => {
    const pick = await dialog.showOpenDialog(win,{title:"新工程保存位置",properties:["openDirectory","createDirectory"]});
    if (pick.canceled || !pick.filePaths[0]) return null;
    const dir = await validateOutputRoot(pick.filePaths[0]);
    writeFileSync(saveFile,JSON.stringify(dir),"utf8");
    return saveDir = dir;
  });
  handle("openProjectFolder", async input => {
    const dir=await validateOutputRoot(input);
    if (await projectPath(dir)!==dir) throw Error("请选择工程目录。");
    const error=await shell.openPath(dir);
    if (error) throw Error("无法打开工程目录。");
  });
  handle("getChats", () => loadJson(chatFile) ?? []);
  handle("saveChats", chats => {
    if (!Array.isArray(chats) || chats.length>40) throw new Error("对话记录无效。");
    const json = JSON.stringify(chats);
    if (Buffer.byteLength(json)>8*1024*1024) throw new Error("对话记录过大。");
    writeFileSync(chatFile+".tmp",json,"utf8");
    renameSync(chatFile+".tmp",chatFile);
  });
  handle("pickProjectDir", async folder => {
    if (folder===true) {
      const pick = await dialog.showOpenDialog(win,{title:"选择 .eprj3 工程文件夹",properties:["openDirectory"]});
      return pick.canceled ? null : projectPath(pick.filePaths[0]);
    }
    const result = await dialog.showOpenDialog(win, {
      title: "选择嘉立创 EDA 工程", properties: ["openFile"],
      filters: [{ name: "嘉立创 EDA 工程", extensions: ["eprj3", "epro2", "epro", "zip", "epcb2", "esch2"] },
        { name:"旧版离线数据库（识别格式）", extensions:["eprj","eprj2"] }],
    });
    const file = result.filePaths[0];
    if (result.canceled || !file) return null;
    if (!/\.(eprj[23]?|epro2?|zip|epcb2|esch2)$/i.test(file) || !(await lstat(file)).isFile()) throw new Error("请选择支持的工程或文档。");
    return projectPath(file);
  });
  handle("getRecentProjects", async () => {
    const paths = await Promise.all(recent.map(p => projectPath(p).catch(() => null)));
    return paths.filter(Boolean);
  });
  handle("addRecentProject", async input => {
    const dir = await projectPath(input);
    recent = [dir, ...recent.filter(p => relative(p, dir) !== "")].slice(0, 6);
    writeFileSync(history, JSON.stringify(recent), "utf8");
    return recent;
  });
  handle("openInEda", input => openInEda(win, input));
  handle("getDesktopStatus", () => manager.getStatus());
  await win.loadURL(url);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", event => {
    if (!shutdown) return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    void shutdown().catch(console.error).finally(() => {
      shutdown = undefined;
      app.quit();
    });
  });
  app.whenReady().then(start).catch(error => {
    dialog.showErrorBox("CircuitGuard Studio 启动失败", String(error));
    app.quit();
  });
}
