// 沙箱中只需要 Electron 内置模块，不依赖 Node 的 exports 或文件系统。
const { contextBridge, ipcRenderer, webUtils }: typeof import("electron") = require("electron");

interface DesktopBridge {
  pickSaveDir(): Promise<string | null>;
  getSaveDir(): Promise<string>;
  openProjectFolder(dir:string): Promise<void>;
  getChats(): Promise<unknown[]>;
  saveChats(chats:unknown[]): Promise<void>;
  pickProjectDir(folder?:boolean): Promise<string | null>;
  getRecentProjects(): Promise<string[]>;
  addRecentProject(dir: string): Promise<string[]>;
  openInEda(dir: string): Promise<string | null>;
  getDesktopStatus(): ReturnType<typeof import("../dist/cli/edaManager.js").enrichDoctorStatus>;
  onProjectDrop(handle: (dir: string, target: string) => void): void;
}

interface Window { circuitguard?: DesktopBridge }

const bridge: DesktopBridge = {
  pickSaveDir: () => ipcRenderer.invoke("pickSaveDir"),
  getSaveDir: () => ipcRenderer.invoke("getSaveDir"),
  openProjectFolder: dir => ipcRenderer.invoke("openProjectFolder",dir),
  getChats: () => ipcRenderer.invoke("getChats"),
  saveChats: chats => ipcRenderer.invoke("saveChats",chats),
  pickProjectDir: folder => ipcRenderer.invoke("pickProjectDir",folder===true),
  getRecentProjects: () => ipcRenderer.invoke("getRecentProjects"),
  addRecentProject: dir => ipcRenderer.invoke("addRecentProject", dir),
  openInEda: dir => ipcRenderer.invoke("openInEda", dir),
  getDesktopStatus: () => ipcRenderer.invoke("getDesktopStatus"),
  onProjectDrop(handle) {
    window.addEventListener("drop", event => {
      event.preventDefault();
      const item = event.dataTransfer?.items[0];
      const file = item?.getAsFile();
      if (!event.isTrusted || !item || !file) return;
      const path = webUtils.getPathForFile(file);
      const dir = item.webkitGetAsEntry()?.isDirectory || /\.(eprj3|epro2?|zip|epcb2|esch2)$/i.test(path) ? path : "";
      const target = event.target instanceof Element ? event.target.closest("[data-path]") : null;
      handle(dir, target?.getAttribute("data-path") ?? "");
    });
  },
};
contextBridge.exposeInMainWorld("circuitguard", bridge);
