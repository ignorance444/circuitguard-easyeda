import type { Connection } from "./standardPower.ts";
import type { BoardSnapshot } from "../semantic/inspectBoard.ts";

type Point = [number,number];
type Pad = {net:string;x:number;y:number;w:number;h:number;through:boolean};
type Track = {net:string;layer:number;points:Point[];width:number};
type Via = {net:string;at:Point;diameter:number;drill:number};

function placedPads(parts:Connection[]):Pad[] {
  return parts.flatMap(({device,pins,place:[x,y,a]})=>device.footprint.pads!.map(p=>{
    const swap=(a+p.rotation)%180!==0;
    return {net:pins[p.padNumber]!,x:x+(a===90?-p.y:a===270?p.y:a===180?-p.x:p.x),y:y+(a===90?p.x:a===270?-p.x:a===180?-p.y:p.y),
      w:swap?p.height:p.width,h:swap?p.width:p.height,through:!!p.holeDiameter || !!p.slotSize};
  }));
}

// 两层 A*。索引的高半区为底层，盲埋孔和盘中孔均不用。
export function routeStandard(parts:Connection[],board:{width:number;height:number},previous?:BoardSnapshot,powerFirst=false) {
  const pitch=4, cols=Math.floor(board.width/pitch), rows=Math.floor(board.height/pitch), size=cols*rows;
  if (size>1_000_000) throw Error("标准模板板框超出布线范围。");
  const tracks:Track[]=[],vias:Via[]=[],pads=placedPads(parts);
  // 定位孔是跨层圆形槽区，独立于焊盘和网络。1 oz 要求 11.811 mil，取 14 mil 留出栅格余量。
  const holes:{x:number;y:number;r:number}[]=[],slotClearance=14;
  for (const {device,place:[x,y,a]} of parts) {
    for (const [dx,dy,r] of device.mountingHoles ?? []) {
      const angle=a*Math.PI/180;
      holes.push({r,
        x:x+dx*Math.cos(angle)-dy*Math.sin(angle),y:y+dx*Math.sin(angle)+dy*Math.cos(angle)});
    }
  }
  const nets=[...new Set(pads.map(p=>p.net))].filter(n=>n!=="NC");
  // 保留端点、料号和位置都未改变的网络作为固定障碍，仅在其余网络运行 A*。
  const keep=new Set<string>();
  if(previous) {
    const prev=new Map(previous.components.map(c=>[c.designator,c]));
    for(const net of nets) {
      if(net==="GND" && !previous.pours.length && parts.some(p=>p.device.supplierId==="C780769"))continue;
      const targets=parts.flatMap(c=>c.device.footprint.pads!.filter(p=>c.pins[p.padNumber]===net)
        .map(p=>c.id+"."+p.padNumber)).sort();
      const old=(previous.graph.nets[net]??[]).map(p=>p.designator+"."+p.padNumber).sort();
      if(JSON.stringify(old)!==JSON.stringify(targets)) continue;
      if(parts.some(c=>{
        if(!Object.values(c.pins).includes(net)) return false;
        const old=prev.get(c.id);
        return old?.properties.key.supplierId!==c.device.supplierId || old?.x!==c.place[0] || old?.y!==c.place[1] ||
          ((old?.angle??0)-c.place[2])%360!==0;
      })) continue;
      if(!previous.traces.some(t=>t.netName===net)) continue;
      keep.add(net);
    }
    for(const t of previous.traces) if(keep.has(t.netName)) {
      if(![t.startX,t.startY,t.endX,t.endY,t.width].every(Number.isFinite) || ![1,2].includes(t.layerId))
        throw Error("原走线缺少几何数据。");
      tracks.push({net:t.netName,layer:t.layerId,width:t.width!,points:[[t.startX!,t.startY!],[t.endX!,t.endY!]]});
    }
    for(const v of previous.vias) if(keep.has(v.net)) {
      if(!v.diameter || !v.drill) throw Error("原过孔缺少几何数据。");
      vias.push({net:v.net,at:[v.x!,v.y!],diameter:v.diameter,drill:v.drill});
    }
  }
  const priority=(n:string)=>powerFirst && n==="+3V3"?-2:n.startsWith("BUCK_")?-1:n.startsWith("USB_")?0:n.startsWith("CC")?1:n==="GND"?4:n.startsWith("+")?3:2;
  const block=new Uint8Array(2*size),noVia=new Uint8Array(size);
  const cost=new Int32Array(size*2),parent=new Int32Array(size*2);
  const index=(x:number,y:number)=>Math.round(y/pitch)*cols+Math.round(x/pitch);
  const xy=(i:number):Point=>[i%cols*pitch,Math.floor(i%size/cols)*pitch];
  const steps=[1,-1,cols,-cols,cols+1,cols-1,1-cols,-1-cols];
  const other=(i:number)=>i<size?i+size:i-size;
  // 对每条异网线段及焊盘按真实铜宽扩展禁布区。额外 1 mil 余量覆盖栅格斜线。
  function obstacle(x:number,y:number,w:number,h:number,layer:number,margin:number,viaMargin:number) {
    const r=Math.max(margin,viaMargin);
    for(let j=Math.max(0,Math.floor((y-h/2-r)/pitch));j<=Math.min(rows-1,(y+h/2+r)/pitch);j++){
      for(let i=Math.max(0,Math.floor((x-w/2-r)/pitch));i<=Math.min(cols-1,(x+w/2+r)/pitch);i++){
        const dx=Math.max(0,Math.abs(i*pitch-x)-w/2),dy=Math.max(0,Math.abs(j*pitch-y)-h/2);
        const d=dx*dx+dy*dy,at=j*cols+i;
        if(d<viaMargin**2) noVia[at]=1;
        if(d<margin**2){
          if(layer!==2) block[at]=1;
          if(layer!==1) block[at+size]=1;
        }
      }
    }
  }
  function path(a:Pad,b:Pad) {
    const start=index(a.x,a.y),end=index(b.x,b.y),ex=end%cols,ey=Math.floor(end/cols);
    cost.fill(0x7fffffff);
    const heap:{at:number;g:number;f:number}[]=[];
    function push(at:number,prev:number,g:number) {
      if(block[at] || cost[at]!<=g) return;
      const x=at%cols,y=Math.floor(at%size/cols);
      if(x<6||x>=cols-6||y<6||y>=rows-6) return;
      cost[at]=g;parent[at]=prev;
      const dx=Math.abs(x-ex),dy=Math.abs(y-ey);
      const node={at,g,f:g+10*Math.max(dx,dy)+4*Math.min(dx,dy)};
      let k=heap.length;
      while(k>0 && heap[(k-1)>>1]!.f>node.f){heap[k]=heap[(k-1)>>1]!;k=(k-1)>>1;}
      heap[k]=node;
    }
    push(start,-1,0);
    if(a.through) push(start+size,-1,0);
    while(heap.length) {
      const {at,g}=heap[0]!,last=heap.pop()!;
      if(heap.length) {
        let k=0;
        while(2*k+1<heap.length){
          let child=2*k+1;
          if(heap[child+1] && heap[child+1]!.f<heap[child]!.f) child++;
          if(heap[child]!.f>=last.f) break;
          heap[k]=heap[child]!;k=child;
        }
        heap[k]=last;
      }
      if(cost[at]!==g) continue;
      if(at===end || (b.through && at===end+size)) {
        const nodes=[];
        for(let p=at;p>=0;p=parent[p]!) nodes.push(p);
        return nodes.reverse();
      }
      for(const step of steps){
        const turn=parent[at]!==-1 && at-(parent[at]!)!==step;
        push(at+step,at,g+(Math.abs(step)===1 || Math.abs(step)===cols?10:14)+(turn?18:0));
      }
      if(!noVia[at%size]) push(other(at),at,g+320);
    }
    throw Error("双层布线未能接通 "+a.net+"，请调整布局。");
  }
  // F103 的 0.5 mm 间距焊盘在 4 mil 栅格上需用 10 mil 电源线出脚。
  const powerWidth=parts.some(p=>p.device.supplierId==="C8734")?10:12;
  for(const net of nets.sort((a,b)=>priority(a)-priority(b))) {
    if(keep.has(net)) continue;
    const width=net==="BUCK_SW"?16:net==="GND" || net.startsWith("+")?powerWidth:8;
    block.fill(0);noVia.fill(0);
    for(const {x,y,r} of holes) obstacle(x,y,0,0,0,r+slotClearance+width/2,r+slotClearance+12+1);
    for(const p of pads) obstacle(p.x,p.y,p.w,p.h,p.through?0:1,p.net===net?0:7+width/2,20);
    for(const t of tracks) {
      for(let k=1;k<t.points.length;k++){
        const [x,y]=t.points[k-1]!,[u,v]=t.points[k]!;
        const n=Math.ceil(Math.hypot(u-x,v-y)/pitch);
        for(let i=0;i<=n;i++) obstacle(x+(u-x)*i/n,y+(v-y)*i/n,0,0,t.layer,7+(width+t.width)/2,19+t.width/2);
      }
    }
    for(const v of vias) obstacle(...v.at,0,0,0,19+width/2,31);
    const todo=pads.filter(p=>p.net===net);
    const done=[todo.shift()!];
    while(todo.length) {
      let best=Infinity,from=done[0]!,idx=0;
      for(const a of done) todo.forEach((b,i)=>{
        const d=Math.hypot(a.x-b.x,a.y-b.y);
        if(d<best){best=d;from=a;idx=i;}
      });
      const to=todo.splice(idx,1)[0]!,nodes=path(from,to);
      let points:Point[]=[xy(nodes[0]!)];
      for(let i=1;i<nodes.length;i++){
        const p=nodes[i-1]!,q=nodes[i]!;
        if(q===other(p)){
          const at=xy(p);
          vias.push({net,at,diameter:24,drill:12});
          obstacle(...at,0,0,0,0,31);
          points=[at];
        } else if(i===nodes.length-1 || nodes[i+1]!-q!==q-p) {
          points.push(xy(q));
          if(i===nodes.length-1 || nodes[i+1]===other(q))
            tracks.push({net,width,layer:q<size?1:2,points});
        }
      }
      done.push(to);
    }
  }
  // 辅助过孔从接地焊盘短接到双面地铜。先按实际布线做两层净距检查，不在焊盘内打孔。
  if(parts.some(p=>p.device.supplierId==="C780769") && !keep.has("GND")) {
    block.fill(0);noVia.fill(0);
    for(const p of pads) obstacle(p.x,p.y,p.w,p.h,p.through?0:1,p.net==="GND"?0:14,21);
    for(const h of holes) obstacle(h.x,h.y,0,0,0,h.r+22,h.r+28);
    for(const t of tracks) if(t.net!=="GND") {
      for(let i=1;i<t.points.length;i++){
        const [x,y]=t.points[i-1]!,[u,v]=t.points[i]!;
        const n=Math.max(1,Math.ceil(Math.hypot(u-x,v-y)/pitch));
        for(let j=0;j<=n;j++) obstacle(x+(u-x)*j/n,y+(v-y)*j/n,0,0,t.layer,14+t.width/2,21+t.width/2);
      }
    }
    for(const v of vias) obstacle(...v.at,0,0,0,v.net==="GND"?0:27,34);
    for(const ref of ["U_REG","C_IN1","C_OUT1","C_OUT2"]) {
      const part=parts.find(p=>p.id===ref)!;
      const pad=placedPads([part]).find(p=>p.net==="GND")!;
      const [x,y]=xy(index(pad.x,pad.y));
      let placed=false;
      for(let d=36;d<=100 && !placed;d+=4) {
        for(const [dx,dy] of [[1,0],[0,1],[0,-1],[-1,0],[1,1],[-1,1],[1,-1],[-1,-1]] as const) {
          const at:Point=[x+dx*d,y+dy*d];
          if(at[0]<36 || at[1]<36 || at[0]>board.width-36 || at[1]>board.height-36 ||
             noVia[index(...at)] || Math.hypot(dx*d,dy*d)>105) continue;
          let ok=true;
          for(let s=0;s<=d;s+=pitch) if(block[index(x+dx*s,y+dy*s)]) {ok=false;break;}
          if(!ok)continue;
          vias.push({net:"GND",at,diameter:24,drill:12});
          tracks.push({net:"GND",layer:1,width:12,points:[[x,y],at]});
          obstacle(...at,0,0,0,0,34);
          placed=true;break;
        }
      }
      if(!placed)throw Error(ref+" 附近没有满足间距的散热过孔位置。");
    }
  }
  return {tracks,vias};
}
