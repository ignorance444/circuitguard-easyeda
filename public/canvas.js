import {visible, layerVisible, copperView} from "./viewer.js";

const overlaps=(a,b)=>a.left<=b.right && a.right>=b.left && a.top<=b.bottom && a.bottom>=b.top;
const area=(left,top,right,bottom)=>({left,top,right,bottom});
const finite=(...values)=>values.every(Number.isFinite);
const rad=a=>a*Math.PI/180;

// 长线和跨板区域不复制到每个桶。保留原绘制次序，命中时反向查找。
export function spatialIndex(items,size=100) {
  const cells=new Map(), large=[];
  function visit(b,fn) {
    const l=Math.floor(b.left/size),r=Math.floor(b.right/size),t=Math.floor(b.top/size),u=Math.floor(b.bottom/size);
    if ((r-l+1)*(u-t+1)>256 || ![l,r,t,u].every(Number.isSafeInteger)) return false;
    for (let y=t;y<=u;y++) for (let x=l;x<=r;x++) fn(x+","+y);
    return true;
  }
  items.forEach((item,i)=>{
    if (!visit(item,k=>{
      if (!cells.has(k)) cells.set(k,[]);
      cells.get(k).push(i);
    })) large.push(i);
  });
  return b=>{
    const set=new Set(large);
    if (!visit(b,k=>{for(const i of cells.get(k) ?? []) set.add(i);})) return items.filter(p=>overlaps(p,b));
    return [...set].sort((a,b)=>a-b).map(i=>items[i]).filter(p=>overlaps(p,b));
  };
}

function transform(b,m) {
  const cx=(b.left+b.right)/2,cy=(b.top+b.bottom)/2;
  const x=m.a*cx+m.c*cy+m.e,y=m.b*cx+m.d*cy+m.f;
  const w=(b.right-b.left)/2,h=(b.bottom-b.top)/2;
  const dx=Math.abs(m.a*w)+Math.abs(m.c*h),dy=Math.abs(m.b*w)+Math.abs(m.d*h);
  return area(x-dx,y-dy,x+dx,y+dy);
}
function union(b,p) {
  b.left=Math.min(b.left,p.left); b.top=Math.min(b.top,p.top);
  b.right=Math.max(b.right,p.right); b.bottom=Math.max(b.bottom,p.bottom);
  return b;
}
const empty=()=>area(Infinity,Infinity,-Infinity,-Infinity);
const place=(x,y,angle=0,back=false)=>new DOMMatrix().translate(x,y).rotate(-angle).scale(back?-1:1,1);
const points=(x,y,u,v)=>area(Math.min(x,u),Math.min(y,v),Math.max(x,u),Math.max(y,v));

function padPath(shape,w,h,r=0) {
  const path=new Path2D();
  if (shape==="RECT" || shape==="OVAL" || shape==="SLOT")
    path.roundRect(-w/2,-h/2,w,h,shape==="RECT"?Math.min(w,h)*Math.min(100,Math.max(0,r))/200:Math.min(w,h)/2);
  else path.ellipse(0,0,w/2,h/2,0,0,Math.PI*2);
  return path;
}
function boardGeometry(board,add,label) {
  const owners=new Map(board.components.map(c=>[c.id,c]));
  const boxes=new Map(board.positionBoxes.map(b=>[b.componentId,b]));
  const bodies=new Set();
  const pick=id=>id && owners.has(id) ? "c:"+id : "";
  const localPaths=new Map();
  function graphic(key,p,m,owner) {
    const back=owner?.layerId===2, id=p.layerId;
    const layer=back && id<=10 ? (id%2?id+1:id-1) : id;
    let path=localPaths.get(p);
    if (!path) localPaths.set(p,path=new Path2D(p.d));
    const b=p.bounds ? p.bounds.reduce((b,q)=>union(b,area(...q)),empty()) : p;
    const parent=owner?.id || p.parentId;
    if (key==="components" && (layer===48 || layer===13)) bodies.add(parent);
    add(b,path,m,{key,layer,owner:pick(parent),net:p.netName,width:p.width || 1,
      fill:p.filled || key==="components" && p.closed || !["lines","silk","components"].includes(key) && p.closed,
      arc:p.arc});
  }
  for (const p of board.outlinePaths) if (p) graphic("outlines",{...p,layerId:11,width:4});
  for (const key of ["pours","fills","keepouts","constraints","slots","lines"])
    for (const p of board[key]) graphic(key,p);
  for (const t of board.traces) {
    const [layer,x,y,u,v,width,net]=Array.isArray(t)?t:[t.layerId,t.startX,t.startY,t.endX,t.endY,t.width,t.netName];
    const path=new Path2D();
    path.moveTo(x,-y);path.lineTo(u,-v);
    add(points(x,-y,u,-v),path,null,{key:"traces",layer,width:width || 1,net});
  }
  for (const p of board.boardSilk) graphic(p.key,p);
  for (const c of board.components) {
    if (!finite(c.x,c.y)) continue;
    const m=place(c.x,-c.y,c.angle,c.layerId===2);
    if (Object.hasOwn(board.footprintSilk,c.footprint))
      for (const p of board.footprintSilk[c.footprint]) graphic(p.key,p,m,c);
    const b=boxes.get(c.id),owner=pick(c.id);
    if (b || !bodies.has(c.id)) {
      const box=b || area(c.x-12,-c.y-12,c.x+12,-c.y+12);
      const path=new Path2D();
      path.rect(box.left,box.top,box.right-box.left,box.bottom-box.top);
      add(box,path,null,{key:"components",layer:c.layerId || 1,owner,width:2,dashed:true,fill:true});
    }
    if (c.designator) label(c.designator,m,{key:"components",layer:c.layerId || 1,
      owner,size:22,reference:true});
  }
  const holes=new Set(board.holes.map(h=>h.id));
  for (const key of ["pads","vias","holes"]) for (const p of board[key]) {
    const w=p.width ?? p.diameter,h=p.height ?? w;
    if (!finite(p.x,p.y,w,h) || w<=0 || h<=0 || key==="pads" && p.componentId===null && holes.has(p.padElementId)) continue;
    const origin=place(p.x,-p.y,p.angle);
    const m=origin.translate(p.offsetX || 0,-(p.offsetY || 0)), poly=p.polygon;
    const item={key:p.footprintVia?"vias":key,layer:p.layerId,owner:pick(p.componentId),net:p.net,fill:true,plated:p.plated,
      width:Math.min(w,h)*.04,metal:m,metalHeight:h};
    if (p.drill>0 && p.holeHeight!==0) {
      item.drill=new Path2D();
      item.drill.addPath(padPath(p.holeType,p.drill,p.holeHeight || p.drill),origin.rotate(-(p.holeAngle || 0)));
    }
    if (poly) add(poly,new Path2D(poly.d),place(p.x,-p.y,poly.rotation,poly.mirror).translate(-poly.x,poly.y),item);
    else add(area(-w/2,-h/2,w/2,h/2),padPath(p.shape || (key==="holes"?"SLOT":"ROUND"),w,h,p.radius),m,item);
  }
  for (const key of ["texts","silk"]) for (const a of board[key]) {
    const reference=owners.get(a.parentId)?.designator===a.value;
    label(a.value,place(a.x,-a.y,a.angle,a.mirror),{key,layer:a.layerId,owner:pick(a.parentId),
      size:a.fontSize || 39,align:a.origin,hint:reference});
  }
}

function schematicGeometry({placed,templates,shapes},add,label) {
  function draw({type,data:p,owner,net,group},m,local=false) {
    const wire=group==="WIRE" || group==="BUS" || type==="BUS" || type==="WIRE";
    const bus=group==="BUS" || type==="BUS";
    const style={key:"schematic",owner:(wire?"w:":"c:")+owner,net,width:p.strokeWidth || (bus?2.2:wire?1.1:.85),
      color:p.strokeColor || (bus?"#275dc5":wire?"#058052":local?"#982f38":"#546582"),
      dashed:/DASH/.test(p.strokeStyle)};
    if (type==="TEXT" || type==="ATTR") {
      if (!finite(p.x,p.y) || type==="ATTR" && !p.valueVisible && !p.keyVisible) return;
      const text=(p.keyVisible?p.key+" ":"")+(p.valueVisible || type==="TEXT" ? p.value ?? p.text ?? "" : "");
      if (!text) return;
      const t=m.translate(p.x,-p.y).rotate(-(p.rotation || 0));
      if (t.a*t.d-t.b*t.c<0) t.scaleSelf(-1,1);
      if (t.a<-.001 || t.b>.999) t.rotateSelf(180);
      label(text,t,{...style,color:p.color || (net?"#07674c":local?"#853345":"#203c91"),
        size:p.fontSize || (local?6.8:10),align:p.align || "LEFT_BOTTOM"});
      return;
    }
    const path=new Path2D();
    let b;
    if (type==="PIN") {
      if (p.display===false || !finite(p.x,p.y,p.length)) return;
      const a=rad(p.rotation || 0),x=p.x+p.length*Math.cos(a),y=-p.y+p.length*Math.sin(a);
      path.moveTo(p.x,-p.y);path.lineTo(x,y); b=points(p.x,-p.y,x,y);
    } else if (type==="RECT") {
      b=points(p.dotX1,-p.dotY1,p.dotX2,-p.dotY2);
      path.roundRect(b.left,b.top,b.right-b.left,b.bottom-b.top,Math.max(0,p.radiusX || 0));
    } else if (["CIRCLE","ELLIPSE","JUNCTION"].includes(type)) {
      const x=p.centerX ?? p.x,y=-(p.centerY ?? p.y),w=p.radius ?? p.radiusX ?? 1.8,h=p.radiusY ?? w;
      if (!finite(x,y,w,h) || w<=0 || h<=0) return;
      path.ellipse(x,y,w,h,0,0,2*Math.PI);
      b=area(x-w,y-h,x+w,y+h);style.fill=type==="JUNCTION";
    } else if (type==="ARC") {
      // 三点圆弧，经过 refer 点。
      const x=p.startX,y=-p.startY,u=p.referX-x,v=-p.referY-y,w=p.endX-x,h=-p.endY-y;
      const det=2*(u*h-w*v);
      if (!det) return;
      const a=(h*(u*u+v*v)-v*(w*w+h*h))/det,b0=(u*(w*w+h*h)-w*(u*u+v*v))/det;
      const r=Math.hypot(a,b0);
      path.arc(x+a,y+b0,r,Math.atan2(-b0,-a),Math.atan2(h-b0,w-a),det<0);
      b=area(x+a-r,y+b0-r,x+a+r,y+b0+r);
    } else if (Array.isArray(p.points)) {
      b=empty();
      for (const q of p.points) {
        if (!finite(q.x,q.y)) return;
        path.lineTo(q.x,-q.y);union(b,area(q.x,-q.y,q.x,-q.y));
      }
      if (p.closed) path.closePath();
    } else if (finite(p.startX,p.startY,p.endX,p.endY)) {
      path.moveTo(p.startX,-p.startY);path.lineTo(p.endX,-p.endY);
      b=points(p.startX,-p.startY,p.endX,-p.endY);
    }
    if (b) add(b,path,m,style);
  }
  for (const a of placed) {
    if (!finite(a.x,a.y) || !Object.hasOwn(templates,a.symbol)) continue;
    const m=place(a.x,-a.y,a.rotation,a.mirror);
    const template=templates[a.symbol];
    const multiple=template.some(r=>r.data?.partId===a.part);
    for (const r of template) if (!multiple || !r.data.partId || r.data.partId===a.part)
      draw({...r,owner:a.id,net:a.net},m,true);
  }
  for (const s of shapes) draw(s,new DOMMatrix());
}

const order=["outlines","pours","fills","components","traces","lines","keepouts","constraints","silk","texts","slots","pads","vias","holes"];
function buildScene(board) {
  const items=[],extent=empty(),measure=document.createElement("canvas").getContext("2d");
  function add(b,path,m,style) {
    if (m) {
      b=transform(b,m);
      const world=new Path2D();
      world.addPath(path,m);path=world;
    }
    if (!finite(b.left,b.right,b.top,b.bottom)) return;
    const r=(style.width || 0)/2;
    const box=area(b.left-r,b.top-r,b.right+r,b.bottom+r);
    const target=style.net?"n:"+style.net:style.owner || "o:"+style.key;
    items.push({...box,...style,path,target});
    union(extent,box);
  }
  function label(value,m,style) {
    const align=style.align || "CENTER_MIDDLE",size=style.size;
    if (typeof value!=="string" || !(size>0)) return;
    if (value.includes("\n")) {
      value.split("\n").forEach((line,i)=>label(line,m.translate(0,i*size*1.1),style));return;
    }
    const font=(board.schematic?"":"bold ")+size+"px Arial, Microsoft YaHei, sans-serif";
    measure.font=font;
    const width=measure.measureText(value).width;
    const x=/^LEFT/.test(align)?0:/^RIGHT/.test(align)?-width:-width/2;
    const y=/BOTTOM$/.test(align)?-size:/TOP$/.test(align)?0:-size/2;
    const path=new Path2D(); path.rect(x,y,width,size);
    add(area(x,y,x+width,y+size),path,m,{...style,fill:true,text:{value,m,x,y:y+size*.83,font}});
  }
  if (board.schematic) schematicGeometry(board.schematic,add,label);
  else boardGeometry(board,add,label);
  const rank=Object.fromEntries(order.map((key,i)=>[key,i]));
  if (!board.schematic) items.sort((a,b)=>rank[a.key]-rank[b.key] || (a.key==="traces"?b.layer-a.layer:0));
  const w=extent.right-extent.left,h=extent.bottom-extent.top;
  const margin=Math.max(w,h)*.038 || 10;
  const bounds=items.length?{x:extent.left-margin,y:extent.top-margin,w:w+2*margin,h:h+2*margin}:{x:0,y:0,w:400,h:210};
  const query=spatialIndex(items,Math.max(1,Math.max(bounds.w,bounds.h)/48));
  const byKind=new Map(),byNet=new Map();
  for (const p of items) {
    if (!byKind.has(p.key)) byKind.set(p.key,{items:[],layers:new Set()});
    if (p.net && (p.key==="traces" || p.key==="pads" || p.key==="vias" || p.arc)) {
      if (!byNet.has(p.net)) byNet.set(p.net,[]);
      byNet.get(p.net).push(p);
    }
    const group=byKind.get(p.key);
    group.items.push(p);group.layers.add(p.layer);
  }
  const edges=byKind.get("outlines")?.items;
  return {items,bounds,query,byKind,byNet,edge:edges?.length===1 && edges[0].fill ? edges[0] : null};
}

export function camera(frame,w,h) {
  const scale=Math.min(w/frame.w,h/frame.h);
  return {x:frame.x+(frame.w-w/scale)/2,y:frame.y+(frame.h-h/scale)/2,scale};
}

export function canvasRenderer(canvas,thumb) {
  const hit=document.createElement("canvas").getContext("2d");
  let board,scene,state,base,detail,frame,pending,timer,thumbKey;
  function display(p) {
    const {viewer:v,focus}=state;
    if (board.schematic) return true;
    if (p.reference && !focus.has(p.owner) && !v.hidden.has("silk")) return false;
    if (v.net && p.hint && state.related.has(p.owner)) return !v.hidden.has(p.key) && layerVisible(v,p.layer);
    if (v.net && p.arc && p.net===v.net) return !v.hidden.has(p.key) && layerVisible(v,p.layer);
    return visible(v,p.key,p.layer,p.net);
  }
  function pick(x,y,tol) {
    if (!scene || state.image) return;
    const hits=scene.query(area(x-tol,y-tol,x+tol,y+tol));
    hit.lineCap="round";
    for (let i=hits.length-1;i>=0;i--) {
      const p=hits[i];
      if (state.viewer.locked.has(p.key) || !display(p)) continue;
      if (p.key==="pours" && scene.edge && display(scene.edge) && !hit.isPointInPath(scene.edge.path,x,y)) continue;
      hit.lineWidth=(p.width || 0)+2*tol;
      if (hit.isPointInStroke(p.path,x,y) || p.fill && p.key!=="outlines" && hit.isPointInPath(p.path,x,y,"evenodd")) {
        if (p.owner && p.key==="pads" && !state.viewer.locked.has("components")) return p.owner;
        return p.target.startsWith("c:") && state.viewer.locked.has("components") ? "o:"+p.key : p.target;
      }
    }
  }
  // 大板按对象种类缓存透明位图。只重算受图层变化影响的类别，锁定只改变命中。
  const cache=new Map();
  function overview(b,w,h) {
    const v=state.viewer;
    if (v.net && !state.image) {
      const group=k=>scene.byKind.get(k)?.items ?? [];
      return raster(b,w,h,true,[...group("outlines"),...(scene.byNet.get(v.net) ?? []),
        ...group("holes"),...group("silk").filter(p=>p.hint)]);
    }
    if (board.schematic || scene.items.length<5000 || state.image || state.focus.size || state.search || v.net || v.focus)
      return raster(b,w,h,true);
    const start=performance.now(),surface=document.createElement("canvas");
    surface.width=w;surface.height=h;
    const ctx=surface.getContext("2d"),stats={};
    const process=JSON.stringify(state.order);
    for (const [key,{items,layers}] of scene.byKind) {
      if (v.hidden.has(key)) continue;
      const shown=[...layers].filter(id=>layerVisible(v,id,key));
      if (!shown.length) continue;
      const signature=[w,h,process,shown.join(","),!!v.solo || v.group!=="all",
        key==="outlines" && copperView(v),
        (key==="silk" || key==="components") && state.colors,
        key==="components" && v.hidden.has("silk"),key==="pours" && !!scene.edge && display(scene.edge)].join("/");
      const cacheKey=(v.solo?"solo:":"")+key;
      let entry=cache.get(cacheKey);
      if (entry?.signature!==signature) {
        entry={...raster(b,w,h,true,items),signature};
        cache.set(cacheKey,entry);
      }
      ctx.drawImage(entry.surface,0,0);
      Object.assign(stats,entry.stats);
    }
    canvas.dataset.drawn=JSON.stringify(stats);
    canvas.dataset.drawMs=(performance.now()-start).toFixed(2);
    return {surface,...camera(b,w,h)};
  }
  function raster(f,w,h,full,subset) {
    const start=performance.now(),surface=document.createElement("canvas");
    surface.width=w;surface.height=h;
    const ctx=surface.getContext("2d"),{x,y,scale}=camera(f,w,h);
    const {viewer:v,focus,info,order:process,image,search}=state;
    const [light,dark,top,bottom,ink]=info.selected.solderMaskColor.palette;
    const metal=info.selected.surfaceFinish.palette;
    ctx.setTransform(scale,0,0,scale,-x*scale,-y*scale);
    ctx.lineJoin=ctx.lineCap="round";
    const b=scene.bounds,coat=ctx.createLinearGradient(b.x,b.y,b.x+b.w,b.y+b.h);
    coat.addColorStop(0,light);coat.addColorStop(1,dark);
    const all=v.group==="all" && !v.solo && !v.net && !v.focus;
    const outlineOnly=copperView(v);
    const viewport=area(x,y,x+w/scale,y+h/scale);
    const list=subset ?? (full ? scene.items : scene.query(viewport));
    const batches=new Map(),drills=new Path2D();
    let dashed=false;
    const stats={},owners=new Set();
    function flush() {
      for (const {color,width,path,opacity} of batches.values()) {
        ctx.globalAlpha=opacity;ctx.strokeStyle=color;ctx.lineWidth=width;ctx.stroke(path);
      }
      batches.clear();
    }
    if (image) ctx.drawImage(image,b.x,b.y,b.w,b.h);
    else for (const p of list) {
      if (!display(p)) continue;
      const {key,layer,path}=p;
      if (key==="components" && p.owner) owners.add(p.owner);
      else stats[key]=(stats[key] || 0)+1;
      const lit=focus.has(p.target) || focus.has(p.owner);
      const opacity=(v.focus && layer!==v.focus || !lit && (focus.size || search)) ? .16 : 1;
      const copper=all && (layer===1 || layer===2)?(layer===1?top:bottom):v.layers.get(layer)?.color || ink;
      const override=p.owner && (key==="silk" || key==="components") && v.silkColors.get(p.owner);
      const color=override || (lit?"#ffad17":p.color || (key==="silk" || key==="texts"?ink:key==="keepouts"?"#ff7794":
        key==="constraints"?"#e6b7ff":key==="components"?"#75e0e7":copper));
      const width=Math.max((p.width || 1)*(lit?1.5:1),(lit?1.8:outlineOnly && key==="outlines"?1.5:.72)/scale);
      if (key==="traces") {
        if (dashed) {ctx.setLineDash([]);dashed=false;}
        const k=layer+" "+width+" "+color+" "+opacity;
        if (!batches.has(k)) batches.set(k,{path:new Path2D(),width,color,opacity});
        batches.get(k).path.addPath(path);
        continue;
      }
      if (batches.size) flush();
      ctx.globalAlpha=opacity;
      if (p.text) {
        const {m,x,y,font,value}=p.text;
        ctx.save();ctx.transform(m.a,m.b,m.c,m.d,m.e,m.f);
        ctx.font=font;ctx.fillStyle=color;ctx.fillText(value,x,y);ctx.restore();
        continue;
      }
      const dash=!!p.dashed || key==="constraints" || key==="keepouts";
      if (dash!==dashed) {
        ctx.setLineDash(dash?[6/scale,4/scale]:[]);
        dashed=dash;
      }
      ctx.lineWidth=width;
      if (key==="pours" && scene.edge && display(scene.edge)) {
        ctx.save();ctx.clip(scene.edge.path);
        ctx.globalAlpha=opacity*(lit ? .36:.115);ctx.fillStyle=color;
        ctx.fill(path,"evenodd");ctx.restore();
      } else if (key==="slots" || key==="holes") {
        ctx.fillStyle=lit?color:"#101d29";ctx.fill(path,"evenodd");
        ctx.strokeStyle=lit?color:"#90a9b3";ctx.stroke(path);
      } else if (p.metal) {
        const covered=key==="vias" && process.viaProcess!=="untented";
        let finish=covered?top:metal[2];
        if (!covered && !lit && p.metalHeight*scale>=3) {
          const m=p.metal,h=p.metalHeight/2;
          finish=ctx.createLinearGradient(m.e-h*m.c,m.f-h*m.d,m.e+h*m.c,m.f+h*m.d);
          metal.forEach((v,i)=>finish.addColorStop(i/3,v));
        }
        ctx.fillStyle=lit?color:finish;ctx.fill(path);
        if (p.drill && !(key==="vias" && process.viaProcess==="plugged")) drills.addPath(p.drill);
      } else {
        if (p.fill && !(outlineOnly && key==="outlines")) {
          ctx.fillStyle=key==="outlines"?coat:color;
          ctx.globalAlpha=opacity*(key==="pours" ? .115:key==="components" ? .12:dash ? .09:key==="fills" ? .66:1);
          ctx.fill(path,"evenodd");ctx.globalAlpha=opacity;
        }
        // 铺铜设计边界可能伸出板外。仅填色，不另描一圈板边。
        if (key!=="pours" || lit) {
          ctx.strokeStyle=key==="outlines" && !lit?"#c7edd1":color;
          if (key==="components" && !lit) ctx.globalAlpha*=.6;
          ctx.stroke(path);
        }
      }
    }
    flush();
    ctx.globalAlpha=1;ctx.fillStyle="#101d29";ctx.fill(drills);
    if (owners.size) stats.components=owners.size;
    if (!subset || v.net) {
      canvas.dataset.drawMs=(performance.now()-start).toFixed(2);
      canvas.dataset.drawn=JSON.stringify(stats);
    }
    return {surface,x,y,scale,stats};
  }
  function blit(target,cache,f) {
    const w=target.width,h=target.height,ctx=target.getContext("2d");
    const {x,y,scale}=camera(f,w,h),ratio=scale/cache.scale;
    ctx.clearRect(0,0,w,h);
    ctx.drawImage(cache.surface,(cache.x-x)*scale,(cache.y-y)*scale,cache.surface.width*ratio,cache.surface.height*ratio);
  }
  function schedule() {
    if (pending) return;
    pending=requestAnimationFrame(()=>{
      pending=0;
      if (!scene) return;
      const t=performance.now();
      const w=Math.round(canvas.clientWidth*devicePixelRatio),h=Math.round(canvas.clientHeight*devicePixelRatio);
      if (w && h && (canvas.width!==w || canvas.height!==h)) {
        canvas.width=w;canvas.height=h;
        if (base && Math.min(w/scene.bounds.w,h/scene.bounds.h)>base.scale*1.05) base=null;
      }
      const b=scene.bounds;
      if (!base) {
        const scale=Math.min(3200/Math.max(b.w,b.h),Math.max(1152/Math.max(b.w,b.h),Math.min(w/b.w,h/b.h)));
        base=overview(b,Math.ceil(b.w*scale),Math.ceil(b.h*scale));
        canvas.dataset.fullDrawn=canvas.dataset.drawn;
      }
      if (thumbKey!==state.key) {
        thumbKey=state.key;
        thumb.width=Math.round((thumb.clientWidth || 300)*devicePixelRatio);
        thumb.height=Math.round((thumb.clientHeight || 180)*devicePixelRatio);
        blit(thumb,base,b);
      }
      if (!w || !h) return;
      blit(canvas,base,frame);
      if (detail) {
        const cam=camera(frame,w,h),ratio=cam.scale/detail.scale;
        canvas.getContext("2d").drawImage(detail.surface,(detail.x-cam.x)*cam.scale,(detail.y-cam.y)*cam.scale,w*ratio,h*ratio);
      }
      canvas.dataset.frameMs=(performance.now()-t).toFixed(2);
    });
  }
  function view(f) {
    frame={...f};
    clearTimeout(timer);
    detail=null;
    schedule();
    timer=setTimeout(()=>{
      if (!scene || !base || !canvas.clientWidth || camera(frame,canvas.width,canvas.height).scale<=base.scale*1.02) return;
      detail=raster(frame,canvas.width,canvas.height,false);
      blit(canvas,detail,frame);
    },115);
  }
  const observer=new ResizeObserver(()=>{if (scene && frame) view(frame);});
  observer.observe(canvas);
  function update(next,options) {
    if (board!==next) {
      cache.clear();
      board=next;scene=board && buildScene(board);
      state=base=detail=thumbKey=null;
      clearTimeout(timer);
    }
    if (!scene) return;
    const {viewer:v,image,order,focus,search}=options;
    const colors=JSON.stringify([...v.silkColors]);
    const key=JSON.stringify([v.group,v.solo,v.focus,[...v.hiddenLayers],[...v.hidden],v.net,v.keepReference,order,!!image,colors]);
    const selection=JSON.stringify([search,[...focus]]);
    if (key!==state?.key || selection!==state?.selection) base=detail=null;
    state={...options,key,selection,colors,related:new Set(board.graph.nets[v.net]?.map(p=>"c:"+p.componentId))};
    return scene.bounds;
  }
  return {view,update,pick};
}
