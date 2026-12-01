import { useSyncExternalStore } from 'react';

/** 右侧“子任务”页要定位到的任务；nonce 用来让重复点击同一任务也能再次触发。 */
export interface TaskFocus {
  readonly taskId: string | undefined;
  readonly nonce: number;
  /** 请求发出的时间戳；面板重新挂载时只响应刚发出的请求。 */
  readonly at: number;
}

let current: TaskFocus = { taskId: undefined, nonce: 0, at: 0 };
const listeners = new Set<() => void>();

export function focusTask(taskId: string | undefined): void {
  current = { taskId, nonce: current.nonce + 1, at: Date.now() };
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useTaskFocus(): TaskFocus {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => current,
  );
}
