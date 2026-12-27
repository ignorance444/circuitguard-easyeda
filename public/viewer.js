import {escapeHtml as escape} from "./markdown.js";

const groups = {independent:"独立对象", contour:"轮廓对象"};
const categories = {
  independent:{components:"元件",silk:"元件丝印",traces:"导线",pads:"焊盘",vias:"过孔",holes:"安装孔",texts:"文本"},
  contour:{outlines:"板框",pours:"铺铜区域",fills:"填充区域",keepouts:"禁止区域",constraints:"约束区域",slots:"挖槽区域",lines:"线条"}
};
export const objectNames = {...categories.independent,...categories.contour};

export function createViewer(board) {
  return {layers:new Map(board?.layers?.map(l=>[l.id,l])), counts:board?.objectCounts ?? {},
    group:"all",solo:0,focus:0,hiddenLayers:new Set(),showEmpty:false,
    hidden:new Set(),locked:new Set(),net:"",keepReference:true};
}

export function setLayerView(view,group="all",solo=0) {
  view.group=group;
  view.solo=solo;
  view.focus=0;
  if (solo) view.hiddenLayers.delete(solo);
  else view.hiddenLayers.clear();
}

export function layerVisible(view,id,key) {
  if (view.hiddenLayers.has(id)) return false;
  const through=id===12 && (key==="pads" || key==="vias");
  if (view.solo) return id===view.solo || through;
  const copper=through || view.layers.get(id)?.kind==="copper";
  return view.group==="all" || (view.group==="copper")===copper;
}

export function visible(view,key,id,net) {
  if (view.hidden.has(key) || !layerVisible(view,id,key)) return false;
  if (!view.net) return true;
  if (key==="outlines" || key==="holes") return view.keepReference;
  return (key==="traces" || key==="pads" || key==="vias") && net===view.net;
}

export function filterState(view,key) {
  const keys=Object.keys(categories[key] ?? (key==="all" ? objectNames : {[key]:true}))
    .filter(k=>view.counts[k]>0);
  const state=set=>keys.every(k=>set.has(k)) ? "off" : keys.some(k=>set.has(k)) ? "mixed" : "on";
  return {keys,shown:state(view.hidden),pick:state(view.locked),count:keys.reduce((n,k)=>n+view.counts[k],0)};
}

export function toggleFilter(view,key,selectable=false) {
  const {keys,shown,pick}=filterState(view,key);
  const set=selectable ? view.locked : view.hidden;
  for (const k of keys) {
    if ((selectable ? pick : shown)==="on") set.add(k);
    else set.delete(k);
  }
}

function eye(name,action,state,disabled="") {
  const label=escape((state==="off" ? "显示" : "隐藏")+name);
  return `<button class="eye" ${action} ${disabled} aria-label="${label}" title="${label}" aria-pressed="${state==="mixed"?"mixed":state==="on"}">
    <i><svg viewBox="0 0 24 24"><path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3"/>
    ${state==="off" ? '<path d="M3 3L21 21" stroke-width="2.6"/>' : ""}</svg></i></button>`;
}

export function filterMarkup(view) {
  function row(key,name,heading=false) {
    const {count,shown,pick}=filterState(view,key);
    const disabled=count ? "" : "disabled";
    return `<div class="objectRow ${heading?"section":""} ${disabled}">
      <span>${name}</span><small>${count}</small>${eye(name,'data-eye="'+key+'"',shown,disabled)}
      <input type="checkbox" data-select="${key}" aria-label="允许选中${name}" title="允许选中${name}"
        ${pick==="on"?"checked":""} ${pick==="mixed"?"data-mixed":""} ${disabled}></div>`;
  }
  return '<div class="objectRow legend"><span>2D 图元对象</span><span>数量</span><span>显隐</span><span>可选</span></div>'+
    row("all","全部",true)+Object.entries(groups).map(([key,name])=>row(key,name,true)+
      Object.entries(categories[key]).map(([k,n])=>row(k,n)).join("")).join("")+
    '<small>仅支持 2D 图元。取消勾选后，画布点击将穿过该类对象。</small>';
}

const swatch=l=>`<svg class="swatch" width="12" height="12"><rect width="100%" height="100%" rx="2" fill="${escape(l.color)}"/></svg>`;
const label=l=>l.id+" "+escape(l.name);
export function copperMarkup(view,stackup) {
  return `<button data-solo="0" aria-pressed="${!view.solo && view.group==="all"}">全部</button>`+
    stackup.filter(l=>l.kind==="copper").map(l=>
      `<button data-solo="${l.id}" aria-pressed="${view.solo===l.id}">${swatch(l)}${label(l)}</button>`).join("");
}

export function layerMarkup(view,board) {
  const stack=board.stackup.map(l=>{
    const thickness=l.thicknessMil ? `<small>${l.thicknessMil} mil</small>` : "";
    return l.kind==="copper" ?
      `<button data-solo="${l.id}" aria-pressed="${view.solo===l.id}">${swatch(l)}${label(l)}${thickness}</button>` :
      `<div class="medium"><i></i>${escape(l.name)}${thickness}</div>`;
  }).join("");
  let rows="";
  for (const [group,title] of Object.entries({top:"顶面",inner:"内层",bottom:"底面",other:"其他",component:"元件"})) {
    const layers=[...view.layers.values()].filter(l=>l.group===group && (view.showEmpty || l.count));
    if (!layers.length) continue;
    rows+='<div class="section">'+title+'</div>';
    for (const l of layers) {
      const on=layerVisible(view,l.id);
      rows+=`<div class="layerRow"><button data-focus="${l.id}" aria-pressed="${view.focus===l.id}" title="聚焦或取消聚焦">
        ${swatch(l)}<span>${label(l)}</span></button><small>${l.count}</small>
        ${eye(l.name,'data-layer="'+l.id+'"',on?"on":"off")}</div>`;
    }
  }
  return `<div class="row stackTitle"><strong>层叠顺序</strong><small>${board.stackup.filter(l=>l.kind==="copper").length} 层铜箔</small></div>
    <div class="stack">${stack || "未识别铜箔层"}</div><small>${escape(board.stackupNote)}</small>
    <div class="row layerTools"><button id="showLayers">全部显示</button><button id="resetViewer">重置</button>
      <label><input type="checkbox" id="emptyLayers" ${view.showEmpty?"checked":""}>显示空层</label></div>${rows}`;
}
