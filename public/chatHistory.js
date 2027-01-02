// 只保存可恢复对话所需的字段，不保存请求、模型配置或工程报告。
function clean(text) {
  return text.replace(/sk-[\w-]{8,}|bearer\s+\S+|(?:token|secret|password|api[_ -]?key|密码|密钥|口令)["']?\s*(?:[:=：]|是|\s)\s*(?:"[^"]*"|'[^']*'|\S+)/gi,"[已隐藏]");
}

const key = path => path?.replaceAll("\\","/").replace(/^[A-Z]:.*/i,p=>p.toLowerCase());
function describe(chat,meta) {
  const dir=chat.projectDir.split(/[\\/]/).at(-2) || "";
  const version=dir.match(/_v(\d+)(?:_(TypeC|MicroUSB|直插|贴片))?_\d{8}-\d{4}$/i);
  const hint=version ? dir : [chat.title,chat.designText,chat.order?.usbConnector].join(" ");
  const family=meta?.family || chat.group || (/esp32[-_ ]?s3/i.test(hint) ? "ESP32-S3" :
    /esp32/i.test(hint) ? "ESP32" : /stm32f103c8t6/i.test(hint) ? "STM32F103C8T6" :
    /rp2040/i.test(hint) ? "RP2040" : /555/.test(hint) ? "555 定时" : /电源指示/.test(hint) ? "电源指示" : "其他");
  const connector=meta?.connector ?? (/micro[-_ ]?usb/i.test(hint) ? "Micro-USB" : /type[-_ ]?c/i.test(hint) ? "Type-C" :
    /直插/.test(hint) ? "直插" : /贴片/.test(hint) ? "贴片" : "");
  chat.group=family;
  chat.version=meta?.version || Number(version?.[1]) || chat.version;
  if (!chat.renamed) {
    if (meta?.title) chat.title=clean(meta.title);
    else if (family!=="其他") chat.title=[family,connector].filter(Boolean).join(" · ");
    else if (version) chat.title=dir.slice(0,version.index);
  }
}

export function chatHistory(records) {
  let entries = Array.isArray(records) ? records.filter(c=>typeof c?.id==="string" && typeof c.title==="string" &&
    (!c.projectDir || typeof c.projectDir==="string") && Array.isArray(c.messages) &&
    c.messages.every(m=>typeof m?.text==="string")).slice(0,40) : [];
  for (const chat of entries) {
    chat.archived=chat.archived===true;
    if (chat.projectDir) describe(chat);
  }
  let current;
  const disk=new Map();
  function find(id) {
    if (id && current?.id===id) return current;
    const saved=entries.find(c=>c.id===id);
    if (saved || !id?.startsWith("disk:")) return saved;
    const item=disk.get(id.slice(5));
    // 磁盘索引不持有可编辑的对话，删除记录时保留原始工程入口。
    return item && {...item,messages:[]};
  }
  function remember(chat) {
    entries=[chat,...entries.filter(c=>c.id!==chat.id)].slice(0,40);
  }
  return {
    get entries() { return entries; },
    get current() { return current; },
    setProjects(projects) {
      disk.clear();
      for (const meta of projects) {
        const path=key(meta.projectDir);
        if (disk.has(path)) continue;
        const chat={id:"disk:"+path,projectDir:meta.projectDir,title:meta.title,messages:[],time:Date.parse(meta.createdAt)||0,
          order:meta.boardMm ? {boardMm:meta.boardMm,layers:meta.layers ?? undefined,voltage:meta.voltage ?? undefined} : undefined};
        describe(chat,meta);
        disk.set(path,chat);
        if (meta.family) for (const entry of entries) if (key(entry.projectDir)===path) describe(entry,meta);
      }
    },
    sections() {
      const recent=[], archived=[], groups=new Map();
      const seen=new Set(entries.map(c=>key(c.projectDir)));
      const projects=[...entries,...[...disk].filter(([path])=>!seen.has(path)).map(([,chat])=>chat)];
      projects.sort((a,b)=>(b.time||0)-(a.time||0));
      for (const chat of projects) {
        if (chat.archived) archived.push(chat);
        else if (!chat.projectDir) recent.push(chat);
        else {
          if (!groups.has(chat.group)) groups.set(chat.group,[]);
          groups.get(chat.group).push(chat);
        }
      }
      return {groups,recent,archived};
    },
    select(id) {
      current=find(id);
      return current;
    },
    rename(id,title) {
      const chat=find(id);
      const name=clean(title).replace(/[\p{Cc}\p{Cf}\p{Extended_Pictographic}]/gu,"").trim().slice(0,60);
      if (!chat || !name) return false;
      chat.title=name;
      chat.renamed=true;
      if (!entries.includes(chat)) remember(chat);
      return true;
    },
    archive(id,archived=true) {
      const chat=find(id);
      if (!chat) return;
      chat.archived=archived;
      if (!entries.includes(chat)) remember(chat);
    },
    relocate(moved) {
      for (const {from,to} of moved) for (const chat of entries) {
        if (key(chat.projectDir)!==key(from)) continue;
        chat.projectDir=to;
        describe(chat);
      }
    },
    remove(id) {
      entries=entries.filter(c=>c.id!==id);
      if (current?.id===id) current=undefined;
    },
    append(text,user,reply=false,lookup) {
      current ??= {id:crypto.randomUUID(),messages:[],archived:false};
      const message = {text:clean(text),user,reply};
      if (user && lookup?.images?.length) message.imageCount=Math.min(4,lookup.images.length);
      if (!user && Array.isArray(lookup?.presets)) {
        message.presets=lookup.presets.slice(0,3);
        if(typeof lookup.presetIntent==="string") message.presetIntent=clean(lookup.presetIntent.slice(0,1200));
      }
      if (!user && lookup?.libraryReport) {
        message.libraryReport=clean(lookup.libraryReport);
        message.libraryCount=lookup.libraryCount;
      }
      if (!current.title || (!current.projectDir && !current.renamed && user && !current.messages.some(m=>m.user)))
        current.title = message.text.replace(/\s+/g," ").slice(0,60);
      current.messages.push(message);
      current.time = Date.now();
      remember(current);
    },
    update(order,designText,projectDir,meta,planIntent) {
      if (!current) return;
      if (projectDir && current.projectDir && key(current.projectDir)!==key(projectDir)) {
        // 改版保留上版的对话快照，后续消息属于新工程。
        const previous=current;
        current={id:crypto.randomUUID(),messages:previous.messages.slice(),time:Date.now(),archived:false};
        if (previous.messages.at(-1)?.user===false)
          previous.messages=previous.messages.slice(0,previous.messages.at(-2)?.user ? -2 : -1);
        remember(current);
      }
      current.order=order;
      current.designText=clean(designText);
      current.planIntent=designText && typeof planIntent==="string" ? clean(planIntent.slice(0,1200)) : undefined;
      if (projectDir) {
        current.projectDir=projectDir;
        if (meta || !current.group) describe(current,meta);
      }
    },
  };
}
