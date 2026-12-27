// 只接受已识别的 PCB 图元参数，绝不把工程字符串当 SVG 命令。
// 保留 mil，转为屏幕坐标（Y 向下）。不完整路径整条跳过。
export function previewPath(raw: unknown): {d:string;closed:boolean;left:number;right:number;top:number;bottom:number}|undefined {
  if (!Array.isArray(raw) || raw.length<4 || raw.length>50000) return;
  const number = (v: unknown): v is number => typeof v==="number" && Number.isFinite(v) && Math.abs(v)<=1e8;
  if (raw[0]==="R") {
    // R 的末两项分别是绕起点旋转的角度和圆角半径（mil）。
    const [,x,y,w,h,angle=0,radius=0] = raw;
    if (raw.length>7 || ![x,y,w,h,angle,radius].every(number) || w<=0 || h<=0 || radius<0) return;
    if (!angle && !radius)
      return {d:`M${x} ${-y}h${w}v${h}h${-w}Z`, closed:true, left:x,right:x+w,top:-y,bottom:h-y};
    const a=angle*Math.PI/180, c=Math.cos(a), s=Math.sin(a), r=Math.min(radius,w/2,h/2);
    const point=(u:number,v:number)=>[x+u*c+v*s,y+u*s-v*c];
    const corner=r ? ["ARC",-90] : ["L"];
    return previewPath([...point(r,0),"L",...point(w-r,0),...corner,...point(w,r),
      "L",...point(w,h-r),...corner,...point(w-r,h),"L",...point(r,h),...corner,...point(0,h-r),
      "L",...point(0,r),...corner,...point(r,0)]);
  }
  if (raw[0]==="CIRCLE") {
    const [,x,y,r] = raw;
    if (raw.length>5 || ![x,y,r].every(number) || r<=0) return;
    const half = `a${r} ${r} 0 1 0 `;
    return {d:`M${x-r} ${-y}${half}${2*r} 0${half}${-2*r} 0Z`, closed:true,
      left:x-r,right:x+r,top:-y-r,bottom:r-y};
  }
  const [x,y] = raw;
  if (!number(x) || !number(y) || !["L","ARC","CARC"].includes(raw[2]) || raw.length<5) return;
  let left=x,right=x,top=-y,bottom=-y, d="M"+x+" "+(-y), px=x,py=y;
  function include(u:number,v:number) {
    left=Math.min(left,u); right=Math.max(right,u);
    top=Math.min(top,-v); bottom=Math.max(bottom,-v);
  }
  for (let i=2; i<raw.length;) {
    const arc=raw[i]==="ARC" || raw[i]==="CARC";
    if (arc || raw[i]==="L") i++;
    const angle=arc ? raw[i++] : 0, u=raw[i++], v=raw[i++];
    if (!number(u) || !number(v) || !number(angle) || Math.abs(angle)>=360) return;
    include(u,v);
    if (angle && (u!==px || v!==py)) {
      const sweep=angle*Math.PI/180, k=.5/Math.tan(sweep/2);
      const cx=(px+u)/2-(v-py)*k, cy=(py+v)/2+(u-px)*k;
      const radius=Math.hypot(px-cx,py-cy), start=Math.atan2(py-cy,px-cx);
      if (!Number.isFinite(radius)) return;
      // 圆弧包围盒只含扫过的极点。屏幕 Y 轴朝下，正角度逆时针。
      const tau=2*Math.PI;
      for (let j=0;j<4;j++) {
        const a=j*Math.PI/2;
        if (((a-start)*Math.sign(angle)+tau)%tau<=Math.abs(sweep))
          include(cx+radius*Math.cos(a),cy+radius*Math.sin(a));
      }
      d+="A"+radius+" "+radius+" 0 "+Number(Math.abs(angle)>180)+" "+Number(angle<0)+" "+u+" "+(-v);
    } else d+="L"+u+" "+(-v);
    px=u; py=v;
  }
  const closed=raw.at(-2)===x && raw.at(-1)===y;
  return {d:d+(closed?"Z":""),closed,left,right,top,bottom};
}

export function estimateSize(outlines: unknown[]) {
  let left=Infinity,right=-Infinity,top=Infinity,bottom=-Infinity;
  for (const raw of outlines) {
    const path=previewPath(raw);
    if (!path) return;
    left=Math.min(left,path.left); right=Math.max(right,path.right);
    top=Math.min(top,path.top); bottom=Math.max(bottom,path.bottom);
  }
  const mm=(mil:number)=>Number((mil*.0254).toFixed(2));
  if (right>left && bottom>top) return {width:mm(right-left),height:mm(bottom-top)};
}
