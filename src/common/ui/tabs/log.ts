/**
 * 公共标签页「日志」（内置「运行日志 | 诊断与状态」分段切换）。
 *
 * 运行日志支持：等级过滤、关键词实时搜索、清空、复制全文、导出 `.log` 文件、
 * 以及上翻历史时的「↓ 回到底部」快捷按钮。
 * 隐藏时暂停 DOM 渲染，重新打开时一次性补齐。
 */

import { el, clear } from '../../utils/dom.ts';
import { copyText } from '../../utils/clipboard.ts';
import {
  readSince,
  dump,
  formatEntry,
  subscribe,
  setLevel,
  getLevel,
  clear as clearLog,
  rawCount,
} from '../../core/log.ts';
import type { LogEntry, LogLevel } from '../../core/log.ts';
import { mountDiagnosticsView } from './diagnostics.ts';
import type { TabContext, TabRegistration } from '../../../sites/types.ts';

const LEVELS: LogLevel[] = ['debug', 'info', 'warn', 'error'];

async function copyAll({ host }: TabContext): Promise<void> {
  const text = dump();
  if (!text) {
    host.toast('当前没有可复制的日志', 'info');
    return;
  }
  const result = await copyText(text);
  if (result.ok) host.toast('已复制当前等级下的日志', 'success');
  else host.toast(`复制日志失败：${result.detail}`, 'error');
}

function downloadLog(text: string): void {
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `szuer-toolbox-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.log`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const tabCss = `
.sztb-pane[data-tab="common:log"] { height: 100%; min-height: 0; overflow: hidden; }
.sztb-log-shell { display: flex; flex-direction: column; gap: 8px; height: 100%; min-height: 0; }
.sztb-log-wrap { position: relative; display: flex; flex-direction: column; gap: 7px; flex: 1 1 auto; min-height: 0; }
.sztb-log-wrap[hidden] { display: none; }
.sztb-log-controls { display: flex; gap: 5px; align-items: center; flex: 0 0 auto; }
.sztb-log-controls > .sztb-select { width: auto; flex: 0 0 auto; padding: 4px 6px; font-size: 11.5px; }
.sztb-log-controls > .sztb-input { flex: 1 1 auto; min-width: 0; padding: 4px 7px; font-size: 11.5px; }
.sztb-log-box {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--sztb-border);
  border-radius: 8px;
  background: var(--sztb-surface);
  overflow: hidden;
}
.sztb-log { overflow: auto; flex: 1 1 auto; padding: 6px; }
.sztb-log-empty { padding: 20px 8px; text-align: center; color: var(--sztb-text-dim); font-size: 12px; }
.sztb-log-jump {
  position: absolute;
  right: 10px;
  bottom: 10px;
  z-index: 2;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.22);
}
.sztb-log-jump[hidden] { display: none; }
.sztb-diag-wrap { display: flex; flex-direction: column; gap: 9px; overflow: auto; flex: 1 1 auto; min-height: 0; padding-right: 2px; }
.sztb-diag-wrap[hidden] { display: none; }
`;

function renderTab(root: HTMLElement, ctx: TabContext): () => void {
  const warnBadge = el('span', { class: 'sztb-badge-count', attrs: { hidden: true } });
  const logSegBtn = el(
    'button',
    { class: 'sztb-seg-tab', attrs: { type: 'button', role: 'tab', 'aria-selected': 'true' } },
    el('span', { text: '运行日志' }),
    warnBadge,
  );
  const diagSegBtn = el(
    'button',
    { class: 'sztb-seg-tab', attrs: { type: 'button', role: 'tab', 'aria-selected': 'false' } },
    el('span', { text: '诊断与状态' }),
  );
  const segBar = el('div', { class: 'sztb-seg-tabs', attrs: { role: 'tablist', 'aria-label': '日志与诊断' } }, logSegBtn, diagSegBtn);

  const levelSelect = el('select', { class: 'sztb-select', attrs: { 'aria-label': '日志等级' } });
  for (const level of LEVELS) {
    const opt = el('option', { text: level, attrs: { value: level } });
    if (level === getLevel()) opt.selected = true;
    levelSelect.appendChild(opt);
  }
  levelSelect.addEventListener('change', () => {
    setLevel(levelSelect.value as LogLevel);
    repaint();
  });

  const searchInput = el('input', {
    class: 'sztb-input',
    attrs: { type: 'search', placeholder: '筛选关键词…', 'aria-label': '筛选日志关键词' },
  });

  const clearBtn = el('button', {
    class: 'sztb-btn',
    text: '清空',
    attrs: { type: 'button', 'data-size': 'sm' },
    on: {
      click: () => {
        clearLog();
        repaint();
      },
    },
  });

  const copyBtn = el('button', {
    class: 'sztb-btn',
    text: '复制',
    attrs: { type: 'button', 'data-size': 'sm' },
    on: { click: () => void copyAll(ctx) },
  });

  const exportBtn = el('button', {
    class: 'sztb-btn',
    text: '导出 .log',
    attrs: { type: 'button', 'data-size': 'sm' },
    on: {
      click: () => {
        const text = dump();
        if (!text) {
          ctx.host.toast('当前没有可导出的日志', 'info');
          return;
        }
        downloadLog(text);
        ctx.host.toast('已导出日志文件', 'success');
      },
    },
  });

  const pre = el('div', { class: 'sztb-log' });
  const emptyHint = el('div', { class: 'sztb-log-empty' });
  const jumpBottomBtn = el('button', {
    class: 'sztb-btn sztb-log-jump',
    text: '↓ 回到底部',
    attrs: { type: 'button', 'data-variant': 'primary', 'data-size': 'sm', hidden: true },
  });
  const logBox = el('div', { class: 'sztb-log-box' }, pre, emptyHint, jumpBottomBtn);

  const logWrap = el(
    'div',
    { class: 'sztb-log-wrap' },
    el('div', { class: 'sztb-log-controls' }, levelSelect, searchInput),
    el('div', { class: 'sztb-toolbar' }, copyBtn, exportBtn, clearBtn),
    logBox,
  );

  const diag = mountDiagnosticsView(ctx.host);
  diag.node.hidden = true;

  let activeMode: 'log' | 'diag' = 'log';
  const setMode = (mode: 'log' | 'diag'): void => {
    activeMode = mode;
    logSegBtn.setAttribute('aria-selected', String(mode === 'log'));
    diagSegBtn.setAttribute('aria-selected', String(mode === 'diag'));
    logWrap.hidden = mode !== 'log';
    diag.node.hidden = mode !== 'diag';
    if (mode === 'diag') diag.refresh();
    else {
      syncRows();
      restoreScroll();
    }
  };
  logSegBtn.addEventListener('click', () => setMode('log'));
  diagSegBtn.addEventListener('click', () => setMode('diag'));

  const shell = el('div', { class: 'sztb-log-shell' }, segBar, logWrap, diag.node);
  root.appendChild(shell);

  const AT_BOTTOM_SLACK = 10;
  let autoScroll = true;
  let lastTop = 0;
  let visible = false;
  let keyword = '';
  let warnCount = 0;
  let errorCount = 0;

  const atBottom = (): boolean =>
    pre.scrollTop + pre.clientHeight >= pre.scrollHeight - AT_BOTTOM_SLACK;

  const syncJumpBtn = (): void => {
    jumpBottomBtn.hidden = autoScroll || pre.scrollHeight <= pre.clientHeight + AT_BOTTOM_SLACK;
  };

  pre.addEventListener('scroll', () => {
    if (pre.clientHeight === 0) return;
    lastTop = pre.scrollTop;
    autoScroll = atBottom();
    syncJumpBtn();
  });

  jumpBottomBtn.addEventListener('click', () => {
    autoScroll = true;
    scrollToBottom();
    syncJumpBtn();
  });

  function scrollToBottom(): void {
    pre.scrollTop = pre.scrollHeight;
  }

  function restoreScroll(): void {
    if (autoScroll) scrollToBottom();
    else pre.scrollTop = Math.min(lastTop, pre.scrollHeight);
    syncJumpBtn();
  }

  function updateWarnBadge(): void {
    const total = warnCount + errorCount;
    warnBadge.hidden = total === 0;
    warnBadge.textContent = total > 99 ? '99+' : String(total);
    warnBadge.dataset['tone'] = errorCount > 0 ? 'error' : 'warn';
  }

  function matchesKeyword(formatted: string): boolean {
    return keyword === '' || formatted.toLowerCase().includes(keyword);
  }

  function line(entry: LogEntry, formatted: string): HTMLElement {
    return el('div', {
      class: 'sztb-log-line',
      text: formatted,
      data: { level: entry.level, seq: String(entry.seq) },
    });
  }

  function syncEmptyHint(): void {
    const count = pre.childElementCount;
    pre.style.display = count === 0 ? 'none' : '';
    emptyHint.style.display = count === 0 ? '' : 'none';
    if (count > 0) return;

    const buffered = rawCount();
    emptyHint.textContent =
      buffered === 0
        ? '暂无日志。'
        : keyword !== ''
          ? `未找到包含「${searchInput.value.trim()}」的日志。`
          : `当前没有等级 ≥ ${getLevel()} 的日志（缓冲里另有 ${buffered} 条被过滤掉了）。`;
  }

  let cursor = 0;
  function syncRows(): boolean {
    const batch = readSince(cursor);
    cursor = batch.cursor;
    let changed = false;
    while (pre.firstElementChild && Number(pre.firstElementChild.getAttribute('data-seq')) < batch.firstSeq) {
      const removedLevel = pre.firstElementChild.getAttribute('data-level');
      if (removedLevel === 'warn') warnCount = Math.max(0, warnCount - 1);
      else if (removedLevel === 'error') errorCount = Math.max(0, errorCount - 1);
      changed = true;
      pre.firstElementChild.remove();
    }
    if (batch.rows.length) {
      const fragment = document.createDocumentFragment();
      for (const entry of batch.rows) {
        if (entry.level === 'warn') warnCount += 1;
        else if (entry.level === 'error') errorCount += 1;
        const formatted = formatEntry(entry);
        if (matchesKeyword(formatted)) {
          fragment.appendChild(line(entry, formatted));
          changed = true;
        }
      }
      if (fragment.childNodes.length > 0) pre.appendChild(fragment);
    }
    updateWarnBadge();
    if (changed || !pre.childElementCount) syncEmptyHint();
    return changed;
  }

  let frame: number | null = null;
  function cancelPending(): void {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
  }

  function repaint(): void {
    cancelPending();
    const stick = autoScroll || atBottom();
    cursor = 0;
    warnCount = 0;
    errorCount = 0;
    clear(pre);
    syncRows();
    autoScroll = stick || !pre.childElementCount;
    restoreScroll();
  }

  searchInput.addEventListener('input', () => {
    keyword = searchInput.value.trim().toLowerCase();
    repaint();
  });

  const sizeObserver = new ResizeObserver(() => {
    const nowVisible = shell.clientHeight > 0;
    if (nowVisible === visible) return;
    visible = nowVisible;
    cancelPending();
    if (visible) {
      if (activeMode === 'log') {
        syncRows();
        restoreScroll();
      } else {
        diag.refresh();
      }
    }
  });
  sizeObserver.observe(shell);

  const off = subscribe(() => {
    if (!visible || activeMode !== 'log' || frame !== null) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      if (syncRows() && autoScroll) scrollToBottom();
      syncJumpBtn();
    });
  });

  return () => {
    cancelPending();
    sizeObserver.disconnect();
    diag.dispose();
    off();
  };
}

export const logTab: TabRegistration = {
  id: 'common:log',
  title: '日志',
  order: 90,
  css: tabCss,
  mount: renderTab,
};
