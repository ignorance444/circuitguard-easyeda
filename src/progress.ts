// 切换阶段时结算上一步。null 表示没有后续步骤。
export type Progress = (next: string | null, summary?: string, failed?: boolean) => void;
export interface ProgressEvent {
  step: string;
  status: "start" | "done" | "failed";
  durationMs: number;
  summary?: string;
}
export function trackProgress(emit?: (event: ProgressEvent) => void): Progress {
  let current: string | null = null, start = 0;
  return (next,summary,failed) => {
    const now = performance.now();
    if (current) emit?.({step:current,status:failed ? "failed" : "done",durationMs:now-start,summary});
    current = next;
    start = now;
    if (next) emit?.({step:next,status:"start",durationMs:0});
  };
}
