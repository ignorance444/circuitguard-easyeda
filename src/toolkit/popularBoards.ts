import type { LibraryDevice } from "../cli/libraryLookup.ts";

// 固定料号只作精确查询条件。卡片中的库字段必须来自该料号的返回记录。
function option(id:string,title:string,tag:string,summary:string,width:number,height:number,
  voltage:number,assemblyMode:string,chipQuery:string) {
  return {id,title,tag,summary,boardMm:{width,height},layers:2,voltage,assemblyMode,chipQuery,
    buildPrompt:"生成这版："+title};
}
const socket=(family:string)=>option(family.toLowerCase()+"-socket",family+" 核心板排母底板","易手焊",
  "两排 2.54 mm 直插排母，带电源入口和指示灯，排母待对脚。",80,45,3.3,"tht","C2883737");
const families={
  esp:[
    option("esp-s3","ESP32-S3-WROOM-1U-N16R2 初版","推荐","Type-C 5V → AMS1117-3.3，原生 USB、复位和 BOOT 键、GPIO 排针。需外接天线。",80,50,3.3,"mixed","C3013945"),
    option("esp-classic","ESP32-WROOM-32E 经典款","经典","Type-C 5V → AMS1117-3.3，双按键、GPIO 和 UART 排针。下载需外接串口模块。",80,50,3.3,"mixed","C2973652"),
    socket("ESP32")],
  stm:[option("stm-f103","STM32F103C8T6 初版","推荐","Type-C 5V → AMS1117-3.3，复位、BOOT0、SWD 与 PC13 指示灯，使用内部 HSI。",80,50,3.3,"mixed","C8734"),socket("STM32")],
  rp:[option("rp2040","RP2040 初版","仅电源示例","主控未接线，不能启动。仅用于演示 Type-C 5V → AMS1117-3.3，未完成 Flash 和时钟。",80,50,3.3,"mixed","C2961140"),socket("Pico")],
  timer:[option("timer-dip","555 经典直插款","推荐","直插定时器和闪灯电路，方便手焊调试。",70,45,5,"tht","C46749"),
    option("timer-sop","555 紧凑贴片款","紧凑","贴片定时器与阻容，保留直插供电入口。",50,35,5,"mixed","C695838")],
  light:[option("light-tht","电源指示板 直插款","推荐","直插电阻与红色指示灯，适合练习手焊。",50,35,5,"tht","C9900011189"),
    option("light-smd","电源指示板 紧凑款","紧凑","贴片电阻和指示灯，搭配直插电源入口。",35,25,3.3,"mixed","C9900020303")],
};
export type BoardOption=ReturnType<typeof option>;
const choices=Object.values(families).flat();

export function popularBoards(text:string,devices:LibraryDevice[]=[]) {
  const s=text.normalize("NFKC");
  const cards=/esp[- ]?32/i.test(s)?families.esp:/stm[- ]?32/i.test(s)?families.stm:
    /rp[- ]?2040|pico/i.test(s)?families.rp:/555|闪灯|闪光|闪烁|定时|延时/.test(s)?families.timer:
    /电源指示|供电指示|指示灯板/.test(s)?families.light:[];
  return cards.map(card=>{
    const d=devices.find(d=>d.supplierId===card.chipQuery);
    return {...card,...(d && {supplierId:d.supplierId,footprintTitle:d.footprintTitle || undefined,
      pinCount:d.pinCount ?? undefined,padCount:d.padCount ?? undefined,datasheetUrl:d.datasheetUrl || undefined})};
  });
}

export function selectedBoard(text:string,last:string) {
  const exact=choices.find(c=>c.buildPrompt===text);
  if (exact) return exact;
  if (!last.includes("款方案")) return;
  const cards=popularBoards(last);
  const reply=text.normalize("NFKC").replace(/\s/g,"").replace(/[。!]$/,"");
  if (/^(按推荐的?做|就用推荐的?|用推荐的|就用这个|直接生成|确认)$/.test(reply)) return cards[0];
  const number=reply.match(/^(?:选|选择|就用)?第?([123一二三])款$/)?.[1];
  if (number) return cards["123一二三".indexOf(number)%3];
  const id=reply.match(/^(?:选|用|就用)?(C\d{4,})$/i)?.[1]?.toUpperCase();
  return cards.find(c=>c.chipQuery===id);
}
