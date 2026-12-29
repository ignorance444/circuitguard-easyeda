// inspect 仅对 .eprj3 文件夹工程和 .epro2 返回 readOnly=false。
export function autoDrcHint(board, enabled, connected) {
  if (board?.readOnly !== false || board.pcbCount !== 1) return "仅支持单 PCB 工程";
  if (board.components.length > 200 || board.traces.length > 5000) return "工程较大，点此手动检查";
  if (!enabled) return "DRC 手动检查";
  if (!connected) return "DRC 未连接";
  return "";
}

// 切换时立即作废旧任务。即使请求已经返回、无法取消，也不能覆盖新工程。
export function projectChecks() {
  let controller = new AbortController();
  const running = new Set();
  function reset() {
    controller.abort();
    controller = new AbortController();
    running.clear();
  }
  async function run(key, task, success, failure, refresh) {
    if (running.has(key)) return;
    const {signal} = controller;
    running.add(key);
    refresh();
    try {
      const report = await task(signal);
      if (!signal.aborted) success(report);
    } catch (error) {
      if (!signal.aborted) failure(error);
    } finally {
      if (!signal.aborted) {
        running.delete(key);
        refresh();
      }
    }
  }
  return {reset,run,busy:key=>running.has(key)};
}
