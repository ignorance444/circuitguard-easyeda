import {escapeHtml as esc} from "./markdown.js";

const $=id=>document.getElementById(id);
const html=v=>esc(String(v??""));
const actions=(selector,fn)=>document.querySelectorAll(selector).forEach(b=>b.onclick=fn);
const sizeText=b=>b.size?b.size.width+" × "+b.size.height+" mm":"";

export function installRevisions({api,current,pick,insert}){
  document.body.insertAdjacentHTML("beforeend",`
  <dialog id="rev-edit" class="rev-dialog" aria-label="增删器件">
    <div class="rev-title"><h2>增删器件</h2><button data-dismiss aria-label="关闭">×</button></div>
    <div class="rev-group"><button id="rev-add" aria-pressed="true">新增器件</button><button id="rev-remove">移除器件</button></div>
    <div id="rev-new">
      <p><button id="rev-sensor">温湿度传感器 · 自动选型</button> <small>填入对话栏，发送后核对 3.3 V 总线、地址与去耦。</small></p>
      <label>立创料号</label><div class="row"><input id="rev-code" placeholder="例如 C718241" maxlength="13" aria-label="立创料号"><button id="rev-query">查询器件库</button></div>
      <p id="rev-lib" role="status">核验型号、封装和引脚后，选择各脚的网络。</p>
      <div id="rev-map" hidden>
        <label for="rev-ref">新位号</label><input id="rev-ref" placeholder="例如 J4" maxlength="31">
        <datalist id="rev-netnames"></datalist>
        <div id="rev-pins"></div>
        <small>输入网络名称或从当前板选择。新网络至少要有两个端点。</small>
      </div>
    </div>
    <div id="rev-old" hidden><label for="rev-existing">选择要移除的器件</label><select id="rev-existing"></select><p id="rev-links"></p></div>
    <div class="rev-bottom"><p id="rev-error" role="alert"></p><button id="rev-use" class="primary">填入对话栏</button><small>可连续填入多个动作。发送后按对话栏当前模式规划或生成独立版本。</small></div>
  </dialog>
  <dialog id="rev-diff" class="rev-dialog" aria-label="PCB 改版对比">
    <div class="rev-title"><h2>PCB 改版对比</h2><span id="rev-name"></span><button data-dismiss aria-label="关闭">×</button></div>
    <div class="rev-source"><label for="rev-base">基准工程</label><input id="rev-base" placeholder="自动查找上一版，也可粘贴工程路径"><button id="rev-browse">选择目录</button><button id="rev-load" class="primary">对比</button></div>
    <p id="rev-status" role="status"></p>
    <section id="rev-view" hidden>
      <div class="rev-tools">
        <div class="rev-group"><button data-mode="split" aria-pressed="true">并排</button><button data-mode="overlay">叠加</button></div>
        <select id="rev-layer" aria-label="对比铜层"><option value="0">双层走线</option><option value="1">仅顶层</option><option value="2">仅底层</option></select>
        <label><input type="checkbox" id="rev-only">只看差异</label>
        <div class="rev-scale"><button id="rev-out" aria-label="缩小">−</button><button id="rev-fit">适配</button><button id="rev-in" aria-label="放大">+</button></div>
      </div>
      <div class="rev-main">
        <div id="rev-boards"></div>
        <div class="rev-report"><div id="rev-total"></div><div id="rev-list"></div></div>
      </div>
      <div class="rev-key"><span>新增</span><span>移除</span><span>器件变更</span><span>保留</span><small>滚轮同步缩放 · 拖动平移 · 点选右侧定位</small></div>
      <small id="rev-foot">按实际 PCB 坐标绘制焊盘、过孔与走线。铜面仅统计边界，完整填充请在嘉立创 EDA 查看。</small>
    </section>
  </dialog>`);
  actions(".rev-dialog [data-dismiss]",e=>e.currentTarget.closest("dialog").close());
  const form=$("rev-edit"),diff=$("rev-diff");
  let device,source,editId=0;
  function resetDevice(){
    editId++;device=undefined;
    $("rev-query").disabled=false;$("rev-map").hidden=true;
    $("rev-lib").textContent="核验型号、封装和引脚后，选择各脚的网络。";
    $("rev-error").textContent="";
  }
  function selectOld(){
    const part=source.components.find(c=>c.designator===$("rev-existing").value);
    $("rev-links").textContent=part?source.pads.filter(p=>p.componentId===part.id)
      .map(p=>p.padNumber+" 脚 "+(p.net||"NC")).join("，")+"。生成前将检查锁定项和剩余端点。":"";
  }
  function switchEdit(remove){
    $("rev-add").setAttribute("aria-pressed",!remove);
    $("rev-remove").setAttribute("aria-pressed",remove);
    $("rev-new").hidden=remove;$("rev-old").hidden=!remove;
    $("rev-error").textContent="";
    if(remove)selectOld();
  }
  actions("[data-parts-edit]",()=>{
    source=current();if(!source)return;
    switchEdit(false);resetDevice();
    $("rev-code").value=$("rev-ref").value="";
    $("rev-existing").replaceChildren(...source.components.map(c=>new Option(c.designator+" · "+(c.properties.key.value || c.deviceName || "")+" · "+(c.properties.key.supplierId||""),c.designator)));
    $("rev-netnames").replaceChildren(...Object.keys(source.graph.nets).sort().map(n=>new Option(n,n)));
    form.showModal();$("rev-code").focus();
  });
  $("rev-sensor").onclick=()=>{form.close();insert("帮我增加一个温湿度传感器");};
  $("rev-code").oninput=resetDevice;
  $("rev-add").onclick=()=>switchEdit(false);
  $("rev-remove").onclick=()=>switchEdit(true);
  $("rev-existing").onchange=selectOld;
  $("rev-query").onclick=async()=>{
    resetDevice();
    const id=editId;
    $("rev-query").disabled=true;
    $("rev-lib").textContent="正在从嘉立创 EDA 查询符号和焊盘…";
    try{
      const result=await api("project/part-library",{code:$("rev-code").value});
      if(id!==editId || !form.open)return;
      device=result;
      $("rev-lib").textContent=[device.title,device.value,device.footprint,device.pads+" 个焊盘"].filter(Boolean).join(" · ");
      $("rev-map").hidden=false;
      $("rev-pins").replaceChildren(...device.pins.map(({name,num})=>{
        const row=document.createElement("label"),field=document.createElement("input");
        row.textContent=num+" 脚"+(name && name!==num?" · "+name:"");field.dataset.num=num;field.setAttribute("list","rev-netnames");
        field.placeholder="输入或选择网络";field.maxLength=32;row.append(field);return row;
      }));
      $("rev-ref").focus();
    }catch(e){if(id===editId)$("rev-lib").textContent=e.message;}
    finally{if(id===editId)$("rev-query").disabled=false;}
  };
  $("rev-use").onclick=()=>{
    const fail=s=>$("rev-error").textContent=s;
    if(source!==current())return fail("当前工程已切换，请重新打开。");
    let text;
    if(!$("rev-old").hidden)text="删除 "+$("rev-existing").value;
    else{
      if(!device)return fail("请先核验立创料号。");
      const ref=$("rev-ref").value.trim().toUpperCase();
      if(!/^[A-Z][A-Z0-9_]*\d$/.test(ref) || source.components.some(c=>c.designator===ref))return fail("请输入未占用的位号，例如 J4。");
      const pins=[...$("rev-pins").querySelectorAll("input")];
      for(const el of pins)if(!/^[+A-Z0-9_][A-Z0-9_+.-]{0,31}$/i.test(el.value.trim())){
        el.focus();return fail("请核对 "+el.dataset.num+" 脚的网络名。");
      }
      text="新增 "+ref+" "+device.code+"，"+pins.map(p=>p.dataset.num+"="+p.value.trim()).join("，");
    }
    form.close();insert(text);
  };
  let report,selected,mode="split",zoom=1,pan=[0,0],drag,ticket=0;
  const fit=()=>{zoom=1;pan=[0,0];};
  actions("[data-compare]",()=>{
    source=current();if(!source)return;
    $("rev-base").value="";$("rev-browse").hidden=!pick;
    $("rev-name").textContent=source.name;
    $("rev-only").checked=false;$("rev-layer").value="0";
    mode="split";diff.showModal();load();
  });
  diff.onclose=()=>{ticket++;report=undefined;drag=undefined;};
  $("rev-browse").onclick=async()=>{const dir=await pick();if(dir){$("rev-base").value=dir;load();}};
  $("rev-load").onclick=load;
  $("rev-base").onkeydown=e=>{if(e.key==="Enter")load();};
  async function load(){
    const id=++ticket;report=undefined;selected=undefined;fit();
    $("rev-view").hidden=true;
    $("rev-status").textContent="正在回读两份 PCB 并比对网络…";
    try{
      const data=await api("project/compare",{before:$("rev-base").value.trim(),after:source.projectDir});
      if(!diff.open || id!==ticket)return;
      report=data;$("rev-base").value=data.base;
      $("rev-status").textContent="";$("rev-view").hidden=false;
      list();draw();
    }catch(e){if(id===ticket)$("rev-status").textContent=e.message;}
  }
  function list(){
    const {changes,nets,outlineChanged}=report;
    $("rev-total").textContent=changes.length+" 个器件 · "+nets.length+" 个网络"+(outlineChanged?" · 板框变更":"");
    const panel=$("rev-list");panel.replaceChildren();
    const section=title=>{const el=document.createElement("h3");el.textContent=title;panel.append(el);};
    function add(title,body,key,kind,info){
      const item=document.createElement("button");
      item.className=kind;item.dataset.key=key;
      item.innerHTML="<strong>"+html(title)+"</strong><small>"+html(body)+"</small>";
      item.onclick=()=>{
        selected=selected?.key===key?undefined:{key,...info};fit();
        if(selected?.ref){
          const p=report.after.parts.find(c=>c.ref===info.ref) || report.before.parts.find(c=>c.ref===info.ref);
          const W=Math.max(report.before.width,report.after.width),H=Math.max(report.before.height,report.after.height);
          if(p){zoom=1.65;pan=[p.x-W/2,H/2-p.y];}
        }
        draw();
      };
      panel.append(item);
    }
    if(changes.length)section("器件变更");
    for(const c of changes){
      const label={added:"新增",removed:"移除",changed:"变更"}[c.kind];
      const part=c.to||c.from;
      const details=[];
      if(c.from && c.to){
        if(c.from.code!==c.to.code)details.push(c.from.code+" → "+c.to.code);
        if(c.from.value!==c.to.value)details.push(c.from.value+" → "+c.to.value);
        if(c.from.angle!==c.to.angle)details.push(c.from.angle+"° → "+c.to.angle+"°");
        if(c.from.x!==c.to.x || c.from.y!==c.to.y)details.push("移动 "+(Math.hypot(c.to.x-c.from.x,c.to.y-c.from.y)*.0254).toFixed(2)+" mm");
      }
      add(c.ref+" · "+label,details.join(" / ") || [part.code,part.value||part.package].filter(Boolean).join(" · "),"c:"+c.ref,c.kind,{ref:c.ref});
    }
    if(nets.length)section("网络差异");
    for(const n of nets){
      const body="线段 −"+n.from.tracks+" / +"+n.to.tracks+"   过孔 −"+n.from.vias+" / +"+n.to.vias;
      add(n.net+" · "+(n.pins?"接线变更":"布线变更"),body,"n:"+n.net,"net",{net:n.net});
    }
    if(!nets.length && !changes.length)section(outlineChanged?"板框已改变":"器件、接线和走线一致");
  }
  const boards=$("rev-boards");
  const H=()=>Math.max(report.before.height,report.after.height);
  const W=()=>Math.max(report.before.width,report.after.width);
  function view(){
    if(!report)return;
    const w=(W()+176)/zoom,h=(H()+176)/zoom;
    for(const svg of boards.querySelectorAll("svg")){
      svg.setAttribute("viewBox",[W()/2+pan[0]-w/2,H()/2+pan[1]-h/2,w,h].join(" "));
    }
    $("rev-fit").textContent=zoom===1?"适配":Math.round(zoom*100)+"%";
  }
  function draw(){
    if(!report)return;
    for(const b of diff.querySelectorAll("[data-mode]"))b.setAttribute("aria-pressed",b.dataset.mode===mode);
    for(const b of $("rev-list").querySelectorAll("button"))b.setAttribute("aria-pressed",b.dataset.key===selected?.key);
    const {before,after,changes}=report;
    const kinds=new Map(changes.map(c=>[c.ref,c.kind]));
    const layer=Number($("rev-layer").value),only=$("rev-only").checked;
    const teal="#43f3be",red="#ff807a",yellow="#ffcb65",neutral="#759594";
    const net=selected?.net;
    const Y=y=>H()-y;
    function outline(b,color){
      return '<rect x="0" y="'+Y(b.height)+'" width="'+b.width+'" height="'+b.height+'" rx="5" stroke="'+color+'" fill="#133532" stroke-width="4"/>';
    }
    function routes(b,isNew,changed){
      const out=[];
      for(const r of b.routes){
        if(r.changed!==changed || layer && r.layer!==layer && r.kind==="track" || only && !changed)continue;
        const on=!net || net===r.net;
        const color=changed?(isNew?teal:red):r.layer===2?"#7795d2":neutral;
        const opacity=on?changed?1:.56:.08;
        const [a,z]=r.points;
        if(r.kind==="via")out.push(`<circle cx="${a[0]}" cy="${Y(a[1])}" r="${r.width/2}" fill="${color}" opacity="${opacity}"/><circle cx="${a[0]}" cy="${Y(a[1])}" r="${r.drill/2}" fill="#11242a"/>`);
        else out.push(`<path d="M${a[0]} ${Y(a[1])}L${z[0]} ${Y(z[1])}" stroke="${color}" stroke-width="${Math.max(r.width,changed?9:5)}" opacity="${opacity}" ${changed&&!isNew&&mode==="overlay"?'stroke-dasharray="22 13"':""}/>`);
      }
      return '<g stroke-linecap="round">'+out.join("")+'</g>';
    }
    function parts(b,isNew,oldOnly=false){
      const pads=[],marks=[],texts=[],labels=[];
      const scale=mode==="split"?1:.76;
      for(const c of b.parts){
        const kind=kinds.get(c.ref);
        if(oldOnly && !kind)continue;
        const points=b.pads.filter(p=>p.ref===c.ref && (!layer || p.layer===layer || p.drill));
        if(!points.length)continue;
        const focus=selected?.ref===c.ref,connected=net && points.some(p=>p.net===net);
        if(only && !kind && !connected && !focus)continue;
        const active=(!net || connected) && (!selected?.ref || focus);
        const tone=kind==="changed"?yellow:isNew?teal:red;
        let x1=Infinity,x2=-Infinity,y1=Infinity,y2=-Infinity;
        for(const p of points){
          const x=p.x,y=Y(p.y),w=p.w||18,h=p.h||18;
          const swap=(p.angle||0)%180!==0;
          x1=Math.min(x1,x-(swap?h:w)/2);x2=Math.max(x2,x+(swap?h:w)/2);
          y1=Math.min(y1,y-(swap?w:h)/2);y2=Math.max(y2,y+(swap?w:h)/2);
        const color=net && net===p.net?"#ffe1a4":kind?tone:"#e3c487";
          const style=`fill="${color}" opacity="${active?1:.3}" transform="translate(${x} ${y}) rotate(${-(p.angle||0)})"`;
          pads.push(p.shape==="ELLIPSE"?`<ellipse rx="${w/2}" ry="${h/2}" ${style}/>`:
            `<rect x="${-w/2}" y="${-h/2}" width="${w}" height="${h}" rx="${p.shape==="OVAL"?Math.min(w,h)/2:2}" ${style}/>`);
          if(p.drill)pads.push(`<circle cx="${x}" cy="${y}" r="${p.drill/2}" fill="#0b1f21"/>`);
        }
        const marked=kind || focus;
        const color=marked?tone:"#9ebeb8";
        marks.push(`<rect x="${x1-19}" y="${y1-19}" width="${x2-x1+38}" height="${y2-y1+38}" rx="11" stroke="${color}" stroke-width="${marked?6:3}" fill="${color}" fill-opacity="${marked?.12:.025}" opacity="${!active?.15:marked?1:.55}" ${oldOnly?'stroke-dasharray="15 10"':""}/>`);
        if(oldOnly && kind==="changed")continue;
        const font=Math.min(64,Math.max(30,scale*W()/48));
        const half=font*(String(c.ref).length*.33+.18);
        const cx=(x1+x2)/2;
        const fits=y=>y>font && y<H() && labels.every(l=>Math.abs(l.cx-cx)>l.half+half || Math.abs(l.y-y)>font*1.15);
        const y=[y1-34,y2+font+20,y1-34-font*1.25,y2+font*2.25+20].find(fits)??(y1>font+30?y1-34:y2+font+20);
        labels.push({cx,half,y});
        texts.push(`<text x="${(x1+x2)/2}" y="${y}" fill="${marked?tone:"#f3faf9"}" opacity="${active?1:.44}" font-size="${font}" text-anchor="middle" stroke="#113432" stroke-width="10" paint-order="stroke" font-weight="600">${html(c.ref)}</text>`);
      }
      return marks.concat(pads,texts).join("");
    }
    const svg=body=>'<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="PCB 走线差异">'+body+'</svg>';
    function card(title,info,content,count){
      return '<figure><figcaption><b>'+html(title)+'</b><span>'+html(info)+'</span></figcaption><div>'+svg(content)+'</div><footer>'+html(count)+'</footer></figure>';
    }
    function side(b,isNew){
      const top=b.routes.filter(t=>t.kind==="track").length,via=b.routes.length-top;
      const count=b.parts.length+" 个器件 · "+top+" 段走线 · "+via+" 个过孔 · "+b.pours.length+" 个铜区";
      return card(isNew?"改版后":"改版前",sizeText(b),outline(b,"#66a8a2")+routes(b,isNew,false)+routes(b,isNew,true)+parts(b,isNew),count);
    }
    boards.dataset.mode=mode;
    boards.innerHTML=mode==="split"?side(before,false)+side(after,true):
      card("叠加对比","虚线为移除走线",outline(after,"#66a8a2")+(report.outlineChanged?outline(before,red).replace('fill="#133532"','fill="none"'):"")+
        routes(after,true,false)+routes(before,false,true)+routes(after,true,true)+parts(before,false,true)+parts(after,true),
        before.parts.length+" → "+after.parts.length+" 个器件 · "+sizeText(before)+" → "+sizeText(after));
    view();
  }
  actions("[data-mode]",e=>{mode=e.currentTarget.dataset.mode;draw();});
  $("rev-only").onchange=$("rev-layer").onchange=draw;
  function scale(factor,point){
    const old=zoom;zoom=Math.max(1,Math.min(12,zoom*factor));
    if(point)pan=pan.map((n,i)=>n+(point[i]-[W()/2,H()/2][i]-n)*(1-old/zoom));
    if(zoom===1)fit();view();
  }
  $("rev-fit").onclick=()=>{fit();view();};
  $("rev-in").onclick=()=>scale(1.35);
  $("rev-out").onclick=()=>scale(1/1.35);
  boards.addEventListener("wheel",e=>{
    const svg=e.target.closest("svg");if(!svg)return;
    e.preventDefault();
    const p=new DOMPoint(e.clientX,e.clientY).matrixTransform(svg.getScreenCTM().inverse());
    scale(e.deltaY<0?1.2:1/1.2,[p.x,p.y]);
  },{passive:false});
  boards.onpointerdown=e=>{
    const svg=e.target.closest("svg");if(!svg)return;
    drag={x:e.clientX,y:e.clientY,k:svg.getScreenCTM().a,pan};
    boards.setPointerCapture(e.pointerId);
  };
  boards.onpointermove=e=>{
    if(!drag)return;
    pan=[drag.pan[0]-(e.clientX-drag.x)/drag.k,drag.pan[1]-(e.clientY-drag.y)/drag.k];view();
  };
  boards.onpointerup=boards.onpointercancel=boards.onlostpointercapture=()=>{drag=undefined;};
}
