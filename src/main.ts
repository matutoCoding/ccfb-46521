import './styles.css';
import { store } from './store';
import { h, clear, toast } from './lib/dom';
import { iconSvg } from './lib/icons';
import type { PageMount, PageCtx } from './pages/ctx';
import { mountMaterials } from './pages/materials';
import { mountPatterns } from './pages/patterns';
import { mountArrange } from './pages/arrange';
import { mountPreview } from './pages/preview';
import { mountCutlist } from './pages/cutlist';
import { mountSettings } from './pages/settings';

const NAV: Array<{ key: string; label: string; icon: string; hash: string }> = [
  { key: 'materials', label: '贝料库', icon: 'materials', hash: '#/materials' },
  { key: 'patterns', label: '纹样', icon: 'patterns', hash: '#/patterns' },
  { key: 'arrange', label: '自动排片', icon: 'arrange', hash: '#/arrange' },
  { key: 'preview', label: '虹彩预览', icon: 'preview', hash: '#/preview' },
  { key: 'cutlist', label: '切片清单', icon: 'cutlist', hash: '#/cutlist' },
  { key: 'settings', label: '设置', icon: 'settings', hash: '#/settings' },
];

const ROUTES: Record<string, PageMount> = {
  materials: mountMaterials,
  patterns: mountPatterns,
  arrange: mountArrange,
  preview: mountPreview,
  cutlist: mountCutlist,
  settings: mountSettings,
};

const ctx: PageCtx = { store, navigate: (hash: string) => { location.hash = hash; }, toast };

let pageCleanup: (() => void) | null = null;

function renderShell(): HTMLElement {
  const app = document.getElementById('app')!;
  clear(app);

  const gpuOk = typeof navigator !== 'undefined' && !!(navigator as unknown as { gpu?: unknown }).gpu;
  const status = h('div', { class: 'top-status', title: gpuOk ? '检测到 WebGPU，预览优先使用 GPU 薄膜干涉渲染' : '未检测到 WebGPU，预览将使用 Canvas2D 兼容渲染' },
    h('span', { class: `status-dot ${gpuOk ? 'ok' : 'warn'}` }),
    h('span', { class: 'status-text', text: gpuOk ? 'WebGPU' : 'Canvas2D' }),
  );

  const nav = h('nav', { class: 'nav-tabs' },
    ...NAV.map((n) =>
      h('button', {
        class: 'nav-tab',
        'data-route': n.key,
        onclick: () => { location.hash = n.hash; },
        html: `${iconSvg(n.icon, 16)}<span>${n.label}</span>`,
      }),
    ),
  );

  const brand = h('div', { class: 'brand', onclick: () => { location.hash = '#/materials'; } },
    h('div', { class: 'brand-mark' }),
    h('div', null,
      h('div', { class: 'brand-title', text: '螺钿镶嵌 · 排片虹彩系统' }),
      h('div', { class: 'brand-sub', text: 'MOTHER-OF-PEARL · THIN-FILM INTERFERENCE' }),
    ),
  );

  const topbar = h('header', { class: 'topbar' }, brand, nav, status);
  const view = h('main', { id: 'view' });
  app.append(topbar, view);
  return view;
}

function parseHash(): { key: string; params: string[] } {
  const raw = location.hash.replace(/^#\/?/, '');
  const parts = raw.split('/').filter(Boolean);
  const key = parts[0] && ROUTES[parts[0]] ? parts[0] : 'materials';
  return { key, params: parts.slice(1) };
}

function route(): void {
  const view = document.getElementById('view');
  if (!view) return;
  if (pageCleanup) {
    try { pageCleanup(); } catch (e) { console.error('page cleanup error', e); }
    pageCleanup = null;
  }
  const { key, params } = parseHash();
  document.querySelectorAll('.nav-tab').forEach((el) => {
    el.classList.toggle('active', (el as HTMLElement).dataset.route === key);
  });
  clear(view);
  const mount = ROUTES[key];
  try {
    pageCleanup = mount(view, ctx, params) ?? null;
  } catch (e) {
    console.error('页面挂载失败', e);
    view.append(h('div', { class: 'page' },
      h('div', { class: 'card card-pad' },
        h('h2', { text: '页面加载出错' }),
        h('p', { style: { color: 'var(--err)', marginTop: '10px' }, text: e instanceof Error ? e.message : String(e) }),
      ),
    ));
  }
  window.scrollTo(0, 0);
}

async function boot(): Promise<void> {
  const app = document.getElementById('app')!;
  app.innerHTML = `
    <div class="boot">
      <div class="boot-pearl"></div>
      <div class="boot-text">螺 钿 系 统 加 载 中</div>
      <div class="boot-bar"><i></i></div>
    </div>`;
  try {
    await Promise.race([
      store.ready,
      new Promise((_, rej) => setTimeout(() => rej(new Error('数据初始化超时')), 20000)),
    ]);
  } catch (e) {
    console.error(e);
    toast('本地数据初始化失败，将以空库启动', 'error', 6000);
  }
  renderShell();
  if (!location.hash) location.hash = '#/materials';
  route();
  window.addEventListener('hashchange', route);
  // 供无头冒烟测试与调试使用
  (window as unknown as Record<string, unknown>).__luodian = { store, navigate: ctx.navigate, route, toast };
}

void boot();
