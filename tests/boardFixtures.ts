import type { LibraryDevice, lookupDevicesViaCli } from "../src/cli/libraryLookup.ts";
import pico from "./fixtures/task037-C2961140.json";
import fixture from "./fixtures/task036.json";
import micro from "./fixtures/task038-C2688802.json";

// 用已有官方几何记录离线重建，保留真实的工程生成、布线、回读和本地 DRC。
const devices=[...fixture,pico].map(({metadata,pins,pads})=>({
  ...metadata,
  symbol:{unit:"10mil",pins:pins.map(([pinNumber,pinName,direction,x,y,length,rotation])=>
    ({pinNumber,pinName,direction,x,y,length,rotation}))},
  footprint:{unit:"mil",pads:pads.map(([padNumber,x,y,width,height,rotation,shape,layerIds,holeDiameter,holeType,slotSize,polygon])=>
    ({padNumber,x,y,width,height,rotation,shape,layerIds,holeDiameter,holeType,slotSize,polygon,plated:true}))},
})) as LibraryDevice[];
devices.push(micro as LibraryDevice);
export const get=(id:string)=>devices.find(d=>d.supplierId===id)!;
export const lookup:typeof lookupDevicesViaCli=async(ids,opts)=>({status:"ok",items:ids.map(get).filter(Boolean),
  companions:opts?.companions?.map(get),queriedAt:"fixture"});
