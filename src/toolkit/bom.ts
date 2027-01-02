import { basename } from "node:path";
import type { BoardSnapshot } from "../semantic/inspectBoard.ts";

export function bomRows(board:BoardSnapshot & {source:string}) {
  return board.components.filter(c=>c.properties.basic.addIntoBom!==false).map(c=>{
    const {supplierId="",manufacturer="",manufacturerId="",value="",supplier=""}=c.properties.key;
    return {designator:c.designator??"",device:c.deviceName??"",footprint:c.footprintName??c.footprint??"",
      value,manufacturer,manufacturerId,supplier,supplierId,quantity:1,
      source:basename(board.source),status:supplierId?"工程已记录料号，采购待复核":"缺少采购料号，未核验"};
  });
}

// 单板元件成本，以人民币元计。保留四位小数，缺价时禁止用零代替。
export type Quotation={budget?:number;prices?:Record<string,{unitPrice:number;source:string}>};
export function estimateBom(rows:ReturnType<typeof bomRows>,quote:Quotation={}) {
  const amount=(n:number)=>{
    const scaled=Math.round(n*10000);
    if(!Number.isFinite(n) || n<0 || n>1e8 || Math.abs(n-scaled/10000)>1e-8)
      throw Error("金额应为非负数，最多四位小数，上限一亿元。");
    return scaled;
  };
  if(!quote || typeof quote!=="object" || Array.isArray(quote) ||
    (quote.prices!==undefined && (!quote.prices || typeof quote.prices!=="object" || Array.isArray(quote.prices))))
    throw Error("报价文件格式不符。");
  const budget=quote.budget===undefined?null:amount(quote.budget);
  const groups=new Map<string,{item:typeof rows[number];refs:string[]}>();
  for(const item of rows) {
    const key=JSON.stringify([item.supplierId || item.designator,item.supplier,item.manufacturerId,item.value,item.footprint]);
    const group=groups.get(key)??{item,refs:[]};
    group.refs.push(item.designator);
    groups.set(key,group);
  }
  let known=0,unpriced=0;
  const parts=[...groups.values()].map(({item,refs})=>{
    const id=item.supplierId;
    const price=id && quote.prices && Object.hasOwn(quote.prices,id) ? quote.prices[id] : undefined;
    if(price!==undefined && (!price || typeof price.source!=="string" || !price.source.trim()))
      throw Error(id+" 缺少报价来源。");
    const subtotal=price ? amount(price.unitPrice)*refs.length : null;
    if(subtotal===null) unpriced+=refs.length;
    else known+=subtotal;
    if(!Number.isSafeInteger(known)) throw Error("报价总额过大。");
    return {...item,designator:refs.sort().join(", "),quantity:refs.length,unitPrice:price?.unitPrice??null,
      priceSource:price?.source??"未取得报价",subtotal:subtotal===null?null:subtotal/10000};
  });
  return {currency:"CNY",parts,unpriced,knownSubtotal:known/10000,total:unpriced?null:known/10000,
    budget:quote.budget??null,overBudgetBy:unpriced || budget===null?null:(known-budget)/10000};
}
