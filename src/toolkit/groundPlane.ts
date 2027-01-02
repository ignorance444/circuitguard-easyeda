import {randomBytes} from "node:crypto";
import {readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";
import type {BoardSnapshot} from "../semantic/inspectBoard.ts";

// 仅用于本工具的矩形板。外部板、天线净空区和用户自定义铜面不自动覆盖。
export const inset=18;
export function planeFields(layerId:number,width:number,height:number) {
  return {partitionId:"",groupId:0,netName:"GND",layerId,width:0.2,name:"CG_GND_"+layerId,order:0,
    path:[["R",inset,height-inset,width-2*inset,height-2*inset,0,0]],
    pourType:{pourType:"SOLID",fineness:8},keepIsland:false,locked:false,zIndex:-1};
}

export function managedPlanes(board:BoardSnapshot) {
  const outline=board.outlines[0];
  if(board.outlines.length!==1 || !Array.isArray(outline) || outline[0]!=="R" || outline[1]!==0 ||
    outline[2]!==outline[4] || outline[5] || outline[6] || board.pours.length!==2) return false;
  return [1,2].every(layer=>board.pours.some(p=>p.layerId===layer && p.managed &&
    p.netName==="GND" && JSON.stringify(p.rings)===JSON.stringify(planeFields(layer,Number(outline[3]),Number(outline[4])).path)));
}

export async function addGroundPlanes(dir:string,board:{width:number;height:number;layers:number}) {
  if(board.layers!==2 || ![board.width,board.height].every(n=>Number.isFinite(n)&&n>2*inset)) throw Error("铺铜板框尺寸无效。");
  const path=join(dir,"pcb","PCB1.epcb2"),source=await readFile(path,"utf8");
  if(source.includes('"type":"POUR"') || !source.includes('"netName":"GND"')) throw Error("工程已有覆铜或缺少地网。");
  let ticket=0;
  for(const m of source.matchAll(/"ticket":(\d+)/g))ticket=Math.max(ticket,Number(m[1]));
  const planes=[1,2].map(layer=>JSON.stringify({type:"POUR",ticket:++ticket,id:randomBytes(8).toString("hex")})+
    "||"+JSON.stringify(planeFields(layer,board.width,board.height))+"|");
  await writeFile(path,source.trimEnd()+"\n"+planes.join("\n")+"\n");
}
