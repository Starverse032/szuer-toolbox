import { request } from '../../../common/core/http.ts';
import { el } from '../../../common/utils/dom.ts';
import { LOCAL_BRIDGE } from './llm.ts';

interface ModelRow {
  id: string;
  label: string;
  efforts: string[];
  vision: boolean;
}

function option(value: string, text: string) {
  return el('option', { text, attrs: { value } });
}

export function localControls(model: HTMLInputElement, token: () => string, changed: () => void) {
  const launch = el('a', { class: 'sztb-btn', text: '启用本地桥接', attrs: { href: 'szuer-bridge://start/' } });
  launch.style.textDecoration = 'none';
  const refresh = el('button', { class: 'sztb-btn', text: '读取模型', attrs: { type: 'button' } });
  const status = el('div', { class: 'sztb-field-desc', attrs: { role: 'status' } });
  const provider = el('select', { class: 'sztb-select', attrs: { 'aria-label': '本地服务商' } },
    option('codex', 'Codex'), option('antigravity', 'Antigravity'));
  const models = el('select', { class: 'sztb-select', attrs: { 'aria-label': '本地模型' } });
  const effort = el('select', { class: 'sztb-select', attrs: { 'aria-label': '推理强度' } });
  const row = (label: string, element: HTMLElement) => el('label', { class: 'sztb-field' },
    el('span', { class: 'sztb-field-label', text: label }), element);
  const choices = el('div', { class: 'sztb-field' }, row('本地服务商', provider),
    row('本地模型', models), row('推理强度', effort));
  const node = el('div', { class: 'sztb-field' }, el('div', { class: 'sztb-toolbar' }, launch, refresh),
    el('div', { class: 'sztb-field-desc', text: '首次使用请先运行桥接安装器。已启动时直接读取模型即可。' }), status, choices);
  const cache = new Map<string, ModelRow[]>();
  let active = '';
  let pending: AbortController | undefined;
  const rows = () => cache.get(provider.value) ?? [];
  function levels(selected = '') {
    const list = rows().find(item => item.id === models.value)?.efforts ?? [];
    const required = provider.value === 'antigravity' && list.length > 0;
    effort.replaceChildren(...(required ? [] : [option('', '默认')]), ...list.map(level => option(level, level)));
    if (selected && !list.includes(selected)) effort.add(option(selected, selected + '（已保存）'));
    effort.value = selected || (required ? list[0]! : '');
    effort.disabled = !list.length;
  }
  function draw() {
    const [id, slug = '', level = ''] = model.value.split(':');
    provider.value = id || 'codex';
    models.replaceChildren(option('', 'CLI 默认模型'), ...rows().map(item => option(item.id, item.label)));
    if (slug && !rows().some(item => item.id === slug)) models.add(option(slug, slug + '（已保存）'));
    models.value = slug;
    levels(level);
  }
  function commit() {
    model.value = [provider.value, models.value, effort.value].filter(Boolean).join(':');
    changed();
  }
  function sync(local: boolean) {
    choices.hidden = !local;
    refresh.hidden = !local;
    const next = local ? model.value.split(':')[0]! : '';
    if (active !== next) {
      pending?.abort();
      active = next;
      status.textContent = local ? '填写本地配对令牌后，点击「读取模型」。' : '';
    }
    if (local) draw();
    return provider.value === 'codex' && rows().find(item => item.id === models.value)?.vision !== false;
  }
  async function connect(starting: boolean) {
    pending?.abort();
    const controller = new AbortController();
    pending = controller;
    const signal = controller.signal;
    status.textContent = starting ? '等待本机启动，请在浏览器中确认打开应用…' : '正在读取模型…';
    const get = (path: string, key?: string) => request({
      url: LOCAL_BRIDGE + path, channel: 'gm', rejectRedirects: true, responseType: 'json',
      signal, timeoutMs: key ? 35000 : 3000, headers: key ? { Authorization: 'Bearer ' + key } : {},
    });
    try {
      if (starting) {
        for (let i = 0; i < 8; i++) {
          await new Promise(resolve => setTimeout(resolve, 1200));
          signal.throwIfAborted();
          try {
            const r = await get('/health');
            if (r.status === 200 && (r.json as { service?: string })?.service === 'szuer-cli') break;
            throw Error('version');
          } catch (err) { if (i === 7 || signal.aborted) throw err; }
        }
      }
      signal.throwIfAborted();
      const key = token();
      if (!active || !/^szu-local-[a-f0-9]{64}$/.test(key)) {
        status.textContent = (starting ? '桥接已启动。' : '') + '选择本地方案并填入配对令牌，再读取模型。';
        return;
      }
      const res = await get('/models/' + active, key);
      signal.throwIfAborted();
      if (res.status === 401) { status.textContent = '本地配对令牌不匹配。'; return; }
      if (res.status === 404) { status.textContent = '请更新桥接服务并重新启动。'; return; }
      const data = (res.json as { data?: ModelRow[] })?.data;
      if (res.status !== 200 || !Array.isArray(data) || !data.length ||
          !data.every(m => typeof m.id === 'string' && typeof m.label === 'string' && Array.isArray(m.efforts))) {
        status.textContent = '未能读取模型，请检查 CLI 安装和登录状态。';
        return;
      }
      cache.set(active, data);
      draw();
      status.textContent = '桥接在线 · 已读取 ' + data.length + ' 个模型';
    } catch {
      if (!signal.aborted) status.textContent = '无法连接。请检查油猴本机授权，或手动运行桥接服务。';
    }
  }
  launch.addEventListener('click', e => {
    if (!e.isTrusted) { e.preventDefault(); return; }
    void connect(true);
  });
  refresh.addEventListener('click', () => void connect(false));
  provider.addEventListener('change', () => {
    model.value = provider.value;
    changed();
    void connect(false);
  });
  models.addEventListener('change', () => { levels(); commit(); });
  effort.addEventListener('change', commit);
  return { node, sync, dispose: () => pending?.abort() };
}
