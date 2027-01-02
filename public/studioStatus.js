export function cliIndicator({found,connected,versionMatch,status,hint}) {
  if (found===true && connected===false && versionMatch!==false && status!=="timeout")
    return {detail:"桥接未连接",css:"offline",
      title:"已找到嘉立创 EDA CLI，但客户端桥接未连接；打开嘉立创 EDA 后点击重新检测可启用官方查库与 DRC。离线预览和本地检查仍可用。"};
  const detail=found===false ? "未找到" : versionMatch===false ? "版本不符" : status==="timeout" ? "超时" :
    connected!==true ? "未连接" : status==="ok" ? "已连接" : "部分可用";
  return {detail,css:detail==="已连接" ? "online" : "offline",title:(hint || "")+" 点击重新检测"};
}

export function aiIndicator({state,model,reason}) {
  const online = state==="ready" || state==="running";
  const detail = {ready:"就绪",running:"正在使用",disabled:"离线规则",probing:"检测中"}[state] ||
    (/未找到/.test(reason) ? "未找到 Codex" : /额度|受限/.test(reason) ? "额度受限" :
      /超时/.test(reason) ? "响应超时" : /登录/.test(reason) ? "请登录 Codex" : reason || "不可用");
  return {model,detail,css:online ? "online" : state==="probing" ? "" : "offline",
    title:model+" · "+(reason || detail)};
}

export function buildHint({sending,direct,designText,mode,partEdit=false}) {
  if (sending) return "当前任务仍在进行，请等待或先停止。";
  if (direct) return "许愿直出已开启，发送制作需求即可自动建板。";
  if (!designText) return "还没有待建方案，请先描述要制作的电路。";
  if (!partEdit && mode!=="gpt") return "生成工程需要本地 GPT，请在设置里启用。";
  return "";
}

export function progressSummary(path,result) {
  if (!result) return "未完成";
  if (path==="project/build-from-wish") {
    if (result.mode==="clarification") return "需要补充或改方案";
    const r = result.official;
    const checked = r?.erc?.length && r.erc.every(c=>!c.error && c.problems?.length===0) &&
      r.sync?.ok && !r.drc?.error && r.drc?.problems?.length===0;
    return (checked ? "已生成并校验完成" : "已生成 · 本地校验通过")+
      (result.repairs ? " · 修正 "+result.repairs+" 轮" : "");
  }
  if (path!=="chat/stream") return "检查结束";
  if (result.blocked) return "超出设计范围";
  if (result.mode==="facts") return "本地工程回读";
  if (result.mode==="calculator") return "已计算线宽";
  if (result.mode==="offline") return "使用离线规则";
  return result.planned ? "已整理方案" : "已分析";
}
