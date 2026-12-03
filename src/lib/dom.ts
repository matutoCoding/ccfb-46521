// 极简 DOM 构建与通用 UI 工具（无第三方依赖）

export type Child = Node | string | null | undefined | false | Child[];

function appendChild(el: HTMLElement, c: Child): void {
  if (c === null || c === undefined || c === false) return;
  if (Array.isArray(c)) {
    for (const x of c) appendChild(el, x);
    return;
  }
  el.append(c instanceof Node ? c : document.createTextNode(String(c)));
}

/** hyperscript: h('div.class#id', { onclick, ... }, ...children) */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: Record<string, unknown> | null,
  ...children: Child[]
): HTMLElementTagNameMap[K];
export function h(tag: string, props?: Record<string, unknown> | null, ...children: Child[]): HTMLElement;
export function h(tag: string, props: Record<string, unknown> | null = null, ...children: Child[]): HTMLElement {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class' || k === 'className') el.className = String(v);
      else if (k === 'text') el.textContent = String(v);
      else if (k === 'html') el.innerHTML = String(v);
      else if (k === 'dataset' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v as Record<string, unknown>)) el.dataset[dk] = String(dv);
      } else if (k.startsWith('on') && typeof v === 'function') {
        el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
      } else if (k === 'style' && typeof v === 'object') {
        Object.assign(el.style, v as CSSStyleDeclaration);
      } else if (k === 'value') {
        (el as HTMLInputElement).value = String(v);
      } else if (k === 'checked') {
        (el as HTMLInputElement).checked = Boolean(v);
      } else if (k === 'disabled') {
        (el as HTMLButtonElement).disabled = Boolean(v);
      } else if (k === 'selected') {
        (el as HTMLOptionElement).selected = Boolean(v);
      } else {
        el.setAttribute(k, String(v === true ? '' : v));
      }
    }
  }
  for (const c of children) appendChild(el, c);
  return el;
}

export function clear(el: HTMLElement): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
}

export function fmtMm(v: number): string {
  return `${Math.round(v * 10) / 10}`;
}

export function fmtAreaMm2(v: number): string {
  if (v >= 10000) return `${(v / 10000).toFixed(2)} 万 mm²`;
  return `${Math.round(v).toLocaleString('zh-CN')} mm²`;
}

export function fmtCm2(v: number): string {
  return `${(v / 100).toFixed(1)} cm²`;
}

export function fmtTime(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// ---------- Toast ----------

let toastRoot: HTMLElement | null = null;
export function toast(message: string, kind: 'info' | 'success' | 'error' | 'warn' = 'info', ms = 3200): void {
  if (!toastRoot) {
    toastRoot = h('div', { class: 'toast-root' });
    document.body.append(toastRoot);
  }
  const icon = kind === 'success' ? '✓' : kind === 'error' ? '✕' : kind === 'warn' ? '!' : '•';
  const t = h('div', { class: `toast toast-${kind}` },
    h('span', { class: 'toast-icon', text: icon }),
    h('span', { class: 'toast-msg', text: message }),
  );
  toastRoot.append(t);
  setTimeout(() => {
    t.classList.add('toast-out');
    setTimeout(() => t.remove(), 260);
  }, ms);
}

// ---------- Modal ----------

export interface ModalHandle {
  close: () => void;
  body: HTMLElement;
  footer: HTMLElement;
}

export function modal(opts: {
  title: string;
  width?: number;
  body?: Child;
  footer?: Child;
  onClose?: () => void;
}): ModalHandle {
  const overlay = h('div', { class: 'modal-overlay' });
  const body = h('div', { class: 'modal-body' }, opts.body ?? null);
  const footer = h('div', { class: 'modal-footer' }, opts.footer ?? null);
  const closeBtn = h('button', {
    class: 'modal-x',
    'aria-label': '关闭',
    onclick: () => handle.close(),
  }, '✕');
  const dialog = h('div', {
    class: 'modal-dialog',
    style: opts.width ? { width: `${opts.width}px`, maxWidth: '92vw' } : null,
  },
    h('div', { class: 'modal-head' }, h('h3', { text: opts.title }), closeBtn),
    body,
    footer,
  );
  overlay.append(dialog);
  const handle: ModalHandle = {
    close: () => {
      overlay.classList.add('modal-out');
      setTimeout(() => overlay.remove(), 180);
      opts.onClose?.();
    },
    body,
    footer,
  };
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) handle.close();
  });
  document.addEventListener('keydown', function esc(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      handle.close();
      document.removeEventListener('keydown', esc);
    }
  });
  document.body.append(overlay);
  return handle;
}

/** 确认对话框（返回 Promise<boolean>） */
export function confirmDialog(title: string, message: string, okText = '确认', danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    const m = modal({
      title,
      width: 440,
      body: h('p', { class: 'confirm-msg', text: message }),
      footer: [
        h('button', {
          class: 'btn btn-ghost',
          onclick: () => { m.close(); resolve(false); },
        }, '取消'),
        h('button', {
          class: danger ? 'btn btn-danger' : 'btn btn-primary',
          onclick: () => { m.close(); resolve(true); },
        }, okText),
      ],
    });
  });
}

// ---------- 文件下载 ----------

export function downloadText(filename: string, content: string, mime = 'text/plain'): void {
  const blob = new Blob([content], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function downloadDataUrl(filename: string, dataUrl: string): void {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
}

/** 读取文件为文本 */
export function readFileText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result ?? ''));
    r.onerror = () => reject(r.error);
    r.readAsText(file);
  });
}
