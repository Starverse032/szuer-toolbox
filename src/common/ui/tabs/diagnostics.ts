/**
 * 「日志 → 诊断与状态」子视图。
 * 整合站点登录态真实探测、运行环境快照与一键复制脱敏诊断报告。
 */

import { clear, el } from '../../utils/dom.ts';
import { copyText } from '../../utils/clipboard.ts';
import { backendName, hasGmStorage } from '../../core/storage.ts';
import { getIntervalMs, queueDepth, RECOMMENDED_MIN_INTERVAL_MS } from '../../core/http.ts';
import { dump, getLevel } from '../../core/log.ts';
import {
  getSiteDiagnostic,
  getStatusSnapshot,
  maskSecretValue,
  type SiteDiagnostic,
} from '../../core/diagnostics.ts';
import type { PanelApi } from '../../../sites/types.ts';

function kvCell(label: string, value: string, tone?: 'ok' | 'warn' | 'error' | 'neutral'): HTMLElement {
  return el(
    'div',
    { class: 'sztb-kv-cell' },
    el('div', { class: 'sztb-kv-label', text: label }),
    el('div', {
      class: 'sztb-kv-val',
      text: value,
      ...(tone && tone !== 'neutral' ? { data: { tone } } : {}),
    }),
  );
}

function buildDiagnosticReport(lastDiag: SiteDiagnostic | null): string {
  const snap = getStatusSnapshot();
  const lines = [
    '=== 深大人工具箱 诊断报告 ===',
    `时间：${new Date().toISOString()}`,
    `URL：${location.origin}${location.pathname}`,
  ];
  if (snap) {
    const ver = snap.buildNo === null ? `v${snap.version}` : `v${snap.version}#${snap.buildNo}`;
    lines.push(
      `版本：${ver}（构建于 ${snap.buildTime ?? '开发模式'}）`,
      `分派：${snap.resolution} / 适配器：${snap.adapterId ?? '无'} / 标签数：${snap.tabCount}`,
      `已注册站点：${snap.registeredAdapters.join('、') || '无'}`,
    );
  }
  lines.push(
    `存储后端：${backendName()}（GM 可用：${hasGmStorage() ? '是' : '否'}）`,
    `HTTP 间隔：${getIntervalMs()}ms / 排队：${queueDepth()} / 日志等级：${getLevel()}`,
  );
  if (lastDiag) {
    const statusText = lastDiag.badge ?? (lastDiag.loggedIn === true ? '已就绪' : lastDiag.loggedIn === false ? '未登录' : '未知');
    lines.push('', `--- 站点状态：${statusText} ---`);
    if (lastDiag.source) lines.push(`探测方式：${lastDiag.source}`);
    for (const f of lastDiag.fields ?? []) {
      lines.push(`${f.label}：${f.secret ? maskSecretValue(f.value) : f.value}`);
    }
    if (lastDiag.error) lines.push(`错误：${lastDiag.error}`);
  }
  const logLines = dump().split('\n').filter(Boolean);
  const tail = logLines.slice(-30);
  if (tail.length > 0) {
    lines.push('', `--- 最近 ${tail.length} 条日志 ---`, ...tail);
  }
  return lines.join('\n');
}

export function mountDiagnosticsView(host: PanelApi): {
  node: HTMLElement;
  refresh: () => void;
  dispose: () => void;
} {
  let disposed = false;
  let seq = 0;
  let lastDiag: SiteDiagnostic | null = null;

  const loginCard = el('section', { class: 'sztb-card' });
  const envGrid = el('div', { class: 'sztb-kv-grid' });
  const envCard = el(
    'section',
    { class: 'sztb-card' },
    el('div', { class: 'sztb-card-head' }, el('span', { class: 'sztb-card-title', text: '运行环境' })),
    envGrid,
  );

  const reportBtn = el('button', {
    class: 'sztb-btn',
    text: '复制诊断报告',
    attrs: { type: 'button', 'data-variant': 'soft' },
    on: {
      click: () => {
        void copyText(buildDiagnosticReport(lastDiag)).then((res) => {
          host.toast(res.ok ? '已复制脱敏诊断报告（含最近 30 条日志）' : `复制失败：${res.detail}`, res.ok ? 'success' : 'error');
        });
      },
    },
  });

  const refreshBtn = el('button', {
    class: 'sztb-btn',
    text: '刷新探测',
    attrs: { type: 'button' },
    on: { click: () => refresh() },
  });

  const node = el(
    'div',
    { class: 'sztb-diag-wrap' },
    el('div', { class: 'sztb-toolbar' }, refreshBtn, reportBtn),
    loginCard,
    envCard,
  );

  function renderEnv(): void {
    const snap = getStatusSnapshot();
    const gmOk = hasGmStorage();
    const interval = getIntervalMs();
    const ver = snap ? (snap.buildNo === null ? `v${snap.version}` : `v${snap.version}#${snap.buildNo}`) : '未知';

    clear(envGrid);
    envGrid.append(
      kvCell('脚本版本', ver),
      kvCell('构建时间', snap?.buildTime ? snap.buildTime.replace('T', ' ').slice(0, 19) : '开发模式'),
      kvCell('当前站点', snap?.adapterName ?? snap?.adapterId ?? '仅公共功能'),
      kvCell('分派模式', snap ? `${snap.resolution} · ${snap.tabCount} 页` : '未知'),
      kvCell('存储后端', `${backendName()}${gmOk ? '' : '（降级）'}`, gmOk ? 'ok' : 'warn'),
      kvCell('请求间隔', `${interval}ms${interval < RECOMMENDED_MIN_INTERVAL_MS ? '（偏低）' : ''}`, interval < RECOMMENDED_MIN_INTERVAL_MS ? 'warn' : 'ok'),
      kvCell('队列排队', String(queueDepth()), queueDepth() > 0 ? 'warn' : 'neutral'),
      kvCell('日志等级', getLevel()),
    );
  }

  function renderLogin(state: SiteDiagnostic | null, siteName: string | null, loading = false): void {
    clear(loginCard);
    const tone: 'ok' | 'warn' | 'error' | 'accent' = state === null
      ? 'accent'
      : state.loggedIn === true ? 'ok' : state.loggedIn === false ? 'error' : 'warn';
    const badgeText = loading
      ? '探测中…'
      : state === null
        ? '未接入'
        : state.badge ?? (state.loggedIn === true ? '已登录' : state.loggedIn === false ? '未登录' : '未知');

    loginCard.appendChild(
      el(
        'div',
        { class: 'sztb-card-head' },
        el('span', { class: 'sztb-card-title', text: siteName ? `站点状态 · ${siteName}` : '站点状态' }),
        el('span', { class: 'sztb-pill', text: badgeText, data: { tone } }),
      ),
    );

    if (loading) {
      loginCard.appendChild(el('div', { class: 'sztb-field-desc', text: '正在检查当前站点状态…' }));
      return;
    }

    if (state === null) {
      loginCard.appendChild(el('div', { class: 'sztb-field-desc', text: '当前页面未命中支持诊断的站点适配器。' }));
      return;
    }

    if (state.source) {
      loginCard.appendChild(el('div', { class: 'sztb-field-desc', text: `探测方式：${state.source}` }));
    }

    if (state.fields && state.fields.length > 0) {
      const grid = el('div', { class: 'sztb-kv-grid' });
      for (const f of state.fields) {
        grid.appendChild(kvCell(f.label, f.secret ? maskSecretValue(f.value) : f.value, f.tone));
      }
      loginCard.appendChild(grid);
    }

    if (state.error) {
      loginCard.appendChild(el('div', { class: 'sztb-field-desc', text: state.error, data: { kind: 'error' } }));
    }
  }

  function refresh(): void {
    const mine = ++seq;
    renderEnv();
    const snap = getStatusSnapshot();
    const adapterId = snap?.adapterId ?? null;
    const provider = adapterId === null ? undefined : getSiteDiagnostic(adapterId);
    if (provider === undefined) {
      lastDiag = null;
      renderLogin(null, snap?.adapterName ?? adapterId);
      return;
    }
    renderLogin(null, snap?.adapterName ?? adapterId, true);
    void Promise.resolve().then(provider).then((state) => {
      if (disposed || mine !== seq) return;
      lastDiag = state;
      renderLogin(state, snap?.adapterName ?? adapterId);
    }).catch((err: unknown) => {
      if (disposed || mine !== seq) return;
      lastDiag = { loggedIn: 'unknown', error: err instanceof Error ? err.message : String(err) };
      renderLogin(lastDiag, snap?.adapterName ?? adapterId);
    });
  }

  return {
    node,
    refresh,
    dispose: () => {
      disposed = true;
    },
  };
}
