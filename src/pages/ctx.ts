// 页面挂载上下文
import type { AppStore } from '../store';
import type { toast as ToastFn } from '../lib/dom';

export interface PageCtx {
  store: AppStore;
  navigate: (hash: string) => void;
  toast: typeof ToastFn;
}

export type PageMount = (root: HTMLElement, ctx: PageCtx, params: string[]) => () => void;
