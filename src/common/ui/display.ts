import { read, write } from '../core/storage.ts';
import {
  isSystemNotifyEnabled,
  requestNotifyPermission,
  setSystemNotifyEnabled,
} from '../core/notify.ts';
import { el } from '../utils/dom.ts';

const preferences = [
  { key: 'theme', label: '主题', choices: [['system', '跟随系统'], ['light', '浅色'], ['dark', '深色']] },
  {
    key: 'accent',
    label: '强调色',
    choices: [['blue', '海湾蓝'], ['szu', '荔园红'], ['emerald', '松柏绿'], ['violet', '紫荆紫']],
  },
  {
    key: 'opacity',
    label: '面板透明度',
    choices: [['100', '不透明'], ['94', '微透毛玻璃'], ['86', '轻透毛玻璃']],
  },
  { key: 'font', label: '字号', choices: [['normal', '标准'], ['large', '大字']] },
  { key: 'density', label: '间距', choices: [['comfortable', '舒适'], ['compact', '紧凑']] },
  { key: 'motion', label: '动画', choices: [['system', '跟随系统'], ['reduce', '减少动画']] },
] as const;

const listeners = new Set<() => void>();

function notify(): void {
  for (const fn of [...listeners]) {
    try {
      fn();
    } catch {
      /* 忽略单个订阅者异常 */
    }
  }
}

export function subscribeDisplayPreferences(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function current(pref: (typeof preferences)[number]): string {
  const value = read<string>(`ui:display:${pref.key}`, '');
  return pref.choices.some(([key]) => key === value) ? value : pref.choices[0][0];
}

export function resolvedIsDark(): boolean {
  const theme = read<string>('ui:display:theme', 'system');
  if (theme === 'dark') return true;
  if (theme === 'light') return false;
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function applyDisplayPreferences(host: HTMLElement): void {
  for (const pref of preferences) host.dataset[pref.key] = current(pref);
}

/** 标题栏一键切换浅色/深色主题，并持久化与广播刷新。 */
export function toggleQuickTheme(host: HTMLElement): 'light' | 'dark' {
  const next: 'light' | 'dark' = resolvedIsDark() ? 'light' : 'dark';
  write('ui:display:theme', next);
  applyDisplayPreferences(host);
  notify();
  return next;
}

export function renderDisplayPreferences(root: HTMLElement): HTMLElement {
  const card = el('section', { class: 'sztb-card' });
  card.appendChild(el('div', { class: 'sztb-card-title', text: '外观与交互' }));

  const grid = el('div', { class: 'sztb-pref-grid' });
  const selects = new Map<string, HTMLSelectElement>();

  for (const pref of preferences) {
    const id = `sztb-display-${pref.key}`;
    const select = el(
      'select',
      { class: 'sztb-select', attrs: { id } },
      ...pref.choices.map(([value, text]) => el('option', { text, attrs: { value } })),
    );
    select.value = current(pref);
    select.addEventListener('change', () => {
      write(`ui:display:${pref.key}`, select.value);
      const shadow = root.getRootNode() as ShadowRoot;
      if (shadow.host) applyDisplayPreferences(shadow.host as HTMLElement);
      notify();
    });
    selects.set(pref.key, select);
    grid.appendChild(
      el('div', { class: 'sztb-pref-item' }, el('label', { class: 'sztb-field-label', text: pref.label, attrs: { for: id } }), select),
    );
  }
  card.appendChild(grid);

  const notifyStatus = el('div', { class: 'sztb-field-desc', attrs: { role: 'status' } });
  const notifyCheck = el('input', {
    class: 'sztb-switch',
    attrs: { type: 'checkbox', id: 'sztb-display-notify' },
  });
  notifyCheck.checked = isSystemNotifyEnabled();
  notifyCheck.addEventListener('change', () => {
    const want = notifyCheck.checked;
    setSystemNotifyEnabled(want);
    if (!want) {
      notifyStatus.textContent = '已关闭后台系统通知与标题闪烁。';
      return;
    }
    notifyStatus.textContent = '正在请求系统通知权限…';
    void requestNotifyPermission().then((perm) => {
      if (perm === 'granted') {
        notifyStatus.textContent = '已开启系统通知：任务完成、抢到课或需验证码时会提醒。';
      } else if (perm === 'unsupported') {
        notifyStatus.textContent = '当前环境不支持系统通知，将在后台闪烁网页标题提醒。';
      } else {
        notifyStatus.textContent = '系统通知权限未授权，将在后台闪烁网页标题提醒。';
      }
    });
  });

  const notifyRow = el(
    'div',
    { class: 'sztb-row sztb-row-switch' },
    el(
      'div',
      { class: 'sztb-row-main' },
      el('label', { class: 'sztb-row-label', text: '后台关键事件通知', attrs: { for: 'sztb-display-notify' } }),
      el('span', { class: 'sztb-row-desc', text: '切到其他标签页时，对完成 / 抢课命中 / 验证码弹窗发送系统通知。' }),
    ),
    notifyCheck,
  );
  card.appendChild(notifyRow);
  card.appendChild(notifyStatus);
  card.appendChild(
    el('div', { class: 'sztb-shortcut-hint' }, '全局快捷键：', el('kbd', { text: 'Alt' }), ' + ', el('kbd', { text: 'Shift' }), ' + ', el('kbd', { text: 'S' }), ' 快速展开或收起面板'),
  );

  // 订阅外部（如标题栏一键切换主题）变更，保持下拉选中同步
  const off = subscribeDisplayPreferences(() => {
    if (!card.isConnected) {
      off();
      return;
    }
    for (const pref of preferences) {
      const select = selects.get(pref.key);
      if (select) select.value = current(pref);
    }
  });

  return card;
}
