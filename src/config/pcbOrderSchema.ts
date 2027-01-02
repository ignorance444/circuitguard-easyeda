export type Size = { width: number; height: number };
type Choice = {
  value: string | number; label: string; match: RegExp;
  palette?: string[]; extra?: boolean; note?: string;
};
export interface OrderField {
  key: string; label: string; group: string;
  initial: string | number | Size;
  choices?: Choice[];
  brief?: boolean;
  uiHidden?: boolean;
}

const mask = (value: string, name: string, ...palette: string[]): Choice => ({
  value, label: name + "油", match: new RegExp(name + "色?(?:油|板|阻焊)|阻焊(?:颜色)?(?:为|用)?" + name), palette,
});
const sizes = /(-?\d+(?:\.\d+)?)\s*(mm|毫米|cm|厘米)?\s*[x×*乘]\s*(-?\d+(?:\.\d+)?)\s*(mm|毫米|cm|厘米)?/i;
const mm = (n: string, unit?: string) => Number(n) * (unit === "cm" || unit === "厘米" ? 10 : 1);
const base = "基板规格", process = "表面工艺", order = "打样与供电";
export const pcbOrderSchema: OrderField[] = [
  {key:"layers", label:"板层", group:base, initial:2, brief:true, choices:[
    {value:1,label:"1层",match:/(?:单|一|(?<!\d)1)\s*(?:层|layer)/},
    {value:2,label:"2层",match:/(?:双|二|两|(?<!\d)2)\s*(?:层|layers?)/},
    {value:4,label:"4层",match:/(?:四|(?<!\d)4)\s*(?:层|layers?)/,extra:true,note:"4 层可记录工艺偏好，暂不支持超过 2 层的自动生成。"},
  ]},
  {key:"assemblyMode",label:"封装工艺",group:base,initial:"mixed",brief:true,choices:[
    {value:"mixed",label:"直插+贴片",match:/混装|直插.{0,4}贴片|贴片.{0,4}直插/},
    {value:"tht",label:"仅直插",match:/(?:仅|纯|只用|全)直插|手焊直插/},
    {value:"smd",label:"仅贴片 SMD",match:/(?:仅|纯|只用|全)贴片|贴片|smd|smt/,note:"贴片板：0603/0805/SOIC 可细头烙铁或热风枪焊接，0201/QFN/BGA 建议使用钢网、回流焊或嘉立创 SMT 贴片。"},
  ]},
  {key:"boardMm", label:"板框尺寸", group:base, initial:{width:70,height:45}, brief:true},
  {key:"material",label:"板材",group:base,uiHidden:true,initial:"FR-4",choices:[{value:"FR-4",label:"FR-4",match:/fr[- ]?4/}]},
  {key:"thicknessMm",label:"板厚",group:base,uiHidden:true,initial:1.6,choices:[0.8,1,1.2,1.6,2].map(value=>({
    value,label:value.toFixed(1)+" mm",extra:value!==1.6,
    match:new RegExp("(?<![\\d.])"+String(value).replace(".","\\.")+"(?:\\.0)?\\s*(?:mm|毫米)"),
  }))},
  {key:"copperOz",label:"铜厚",group:base,uiHidden:true,initial:1,choices:[1,2].map(value=>({
    value,label:value+" oz",extra:value===2,match:new RegExp("(?<![\\d.])"+value+"\\s*(?:oz|盎司)"),
  }))},
  {key:"solderMaskColor",label:"阻焊",group:process,initial:"green",uiHidden:true,choices:[
    // 亮部、暗部、顶层、底层、丝印
    mask("green","绿","#197452","#074536","#65b980","#218879","#f5faeb"),
    mask("black","黑","#353941","#141820","#858789","#505c69","#f8f7ef"),
    mask("white","白","#fffef7","#d7dedf","#bbc3be","#8595a1","#16222e"),
    mask("blue","蓝","#205c99","#103562","#73abdc","#3475af","#fafaf0"),
    mask("red","红","#ac3537","#6c1e2b","#e98268","#bc4a56","#fff9eb"),
    mask("yellow","黄","#ffe27b","#dda335","#f6c343","#b27622","#251d13"),
    mask("purple","紫","#75459a","#402163","#c48ad6","#865cb2","#fff8ff"),
  ]},
  {key:"surfaceFinish",label:"表面处理",group:process,initial:"hasl_leadfree",uiHidden:true,choices:[
    {value:"hasl_leaded",label:"有铅喷锡",match:/有铅喷锡/,palette:["#8896a1","#fff","#acb4bc","#616c78"]},
    {value:"hasl_leadfree",label:"无铅喷锡",match:/(?:无铅)?喷锡/,palette:["#a5b4be","#fff","#d2dce1","#687683"]},
    {value:"osp",label:"OSP",match:/osp|抗氧化/,extra:true,palette:["#a85025","#ffdbac","#e68a51","#763619"]},
    {value:"enig",label:"沉金 ENIG",match:/沉金|enig/,extra:true,palette:["#be8526","#fff5b7","#f5ce64","#985f11"]},
  ]},
  {key:"silkscreenMode",label:"丝印",group:process,initial:"standard",uiHidden:true,choices:[
    {value:"standard",label:"普通丝印",match:/(?:普通|标准|单色)丝印/},
    {value:"color",label:"彩色丝印",match:/彩色?丝印/,extra:true,note:"彩色丝印模式（建议白油），通常需搭配白色阻焊。"},
  ]},
  {key:"viaProcess",label:"过孔",group:process,initial:"tented",uiHidden:true,choices:[
    {value:"tented",label:"过孔盖油",match:/过孔盖油/},
    {value:"untented",label:"过孔开窗",match:/过孔开窗/},
    {value:"plugged",label:"塞孔",match:/塞孔/,extra:true},
  ]},
  {key:"quantity",label:"数量",group:order,uiHidden:true,initial:5,choices:[5,10,20,50].map(value=>({
    value,label:value+" 片",extra:value>5,match:new RegExp("(?<![\\d.])"+value+"\\s*(?:片|块板)"),
  }))},
  {key:"voltage",label:"供电",group:order,uiHidden:true,initial:"auto",choices:[
    {value:"auto",label:"自动",match:/自动(?:供电|电压)|电压自动/},
    {value:3.3,label:"3.3 V",match:/(?<![\d.])3\.3\s*(?:v|伏)/},
    {value:5,label:"5 V",match:/(?<![\d.])5\s*(?:v|伏)/},
  ]},
];

export type PcbOrder = Record<string, string | number | Size> & {boardMm:Size};
export function readOrder(input: Record<string, unknown> = {}, schema = pcbOrderSchema) {
  const result = Object.create(null) as PcbOrder;
  for (const field of schema) {
    const value = input[field.key] === undefined ? field.initial : input[field.key];
    if (field.key === "boardMm") {
      const size = value as Size;
      if (![size?.width,size?.height].every(n=>Number.isFinite(n) && n>0))
        throw new Error("板框长宽必须是有效的正数。");
      result.boardMm = {width:size.width,height:size.height};
    } else {
      const choice = field.choices?.find(c=>c.value===value);
      if (!choice) throw new Error(field.label+"选项无效。");
      result[field.key] = choice.value;
    }
  }
  return result;
}

export function matchOrder(text:string, schema = pcbOrderSchema) {
  const patch: Record<string, string | number | Size> = {};
  const hits: string[] = [];
  // 0x50 是总线地址。仍保留 60x40 和带单位的非法板框 0x52mm 供尺寸校验。
  if(/地址|eeprom|i[²2]c|\bu2\b/i.test(text)) text=text.replace(/(?<![\d.])0x[0-9a-f]{2}(?![0-9a-z]|\s*(?:mm|cm|毫米|厘米))/gi," ");
  const size = text.match(sizes);
  if (size) {
    patch.boardMm = {width:mm(size[1]!,size[2] ?? size[4]),height:mm(size[3]!,size[4] ?? size[2])};
    hits.push(size[0]);
    text = text.replace(sizes," ");
  }
  for (const field of schema) {
    for (const c of field.choices ?? []) {
      const hit = text.match(c.match);
      if (hit) { patch[field.key] = c.value; hits.push(hit[0]); break; }
    }
  }
  return {patch,hits};
}

export function orderInfo(config:PcbOrder, schema = pcbOrderSchema) {
  const {width,height} = config.boardMm;
  const summary:string[] = [], notes:string[] = [];
  const selected:Record<string,Choice> = {};
  let extra = false;
  for (const f of schema) {
    const choice = f.choices?.find(c=>c.value===config[f.key]);
    if (choice) selected[f.key] = choice;
    if (f.brief) summary.push(choice?.label ?? [width,height].join("×")+"mm");
    if (choice?.note) notes.push(choice.note);
    if (choice?.extra) extra = true;
  }
  const sizeWarnings:string[] = [];
  if (Math.min(width,height)<20) sizeWarnings.push("板边小于 20 mm，请核对装配净空。");
  if (Math.max(width,height)>200) sizeWarnings.push("板边超过 200 mm，请核对加工尺寸。");
  notes.push(...sizeWarnings);
  const small = Math.max(width,height)<=100;
  notes.push((small ? "尺寸在" : "尺寸超出")+"常规免费打样区间（≤100×100 mm）。"+
    (small && !extra && config.layers===2 ? "通常符合常规免费打样券条件，实际以下单页为准。" :
      "可能产生工艺附加费，请以下单页实价为准。"));
  return {summary:summary.join(" · "),notes,selected,sizeWarnings};
}
