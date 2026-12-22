/**
 * 公共标签页「日志」。
 *
 * 直接读 core/log 的环形缓冲，并订阅增量。支持等级过滤、清空、复制全文。
 * 日志内容已由 core/log 兜底：不含请求头 / cookie / token。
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

const tabCss = `
/*
 * 日志页必须自己就是「有确定高度的容器」，否则粘底一定失效。
 * 根因：.sztb-body 是 padding:10px 的滚动盒（style.css:188），而 .sztb-pane 默认
 * 由内容撑高（style.css:194 只写了 display/flex-direction/gap）⇒ .sztb-log-wrap 的
 * height:100% 遇到「父高度 auto」会退化成 auto，.sztb-log 永远不产生溢出、
 * scrollTop 恒为 0，真正在滚的其实是外层 .sztb-body。
 * 于是「新日志到底」这段逻辑盯的是一个根本没在滚的元素，表现为日志一直停在顶上。
 * 把 pane 钉成 body 的内容高度，滚动权就交回日志区自己（顺带把工具栏固定住）。
 */
.sztb-pane[data-tab="common:log"] { height: 100%; min-height: 0; overflow: hidden; }
.sztb-log-wrap { display: flex; flex-direction: column; gap: 8px; height: 100%; min-height: 0; }
.sztb-log { overflow: auto; flex: 1 1 auto; }
.sztb-log-empty { padding: 20px 8px; text-align: center; color: var(--sztb-text-dim); font-size: 12.5px; }
`;

function renderTab(root: HTMLElement, ctx: TabContext): () => void {
  const levelSelect = el('select', { class: 'sztb-input', style: { width: 'auto' } });
  for (const level of LEVELS) {
    const opt = el('option', { text: level, attrs: { value: level } });
    if (level === getLevel()) opt.selected = true;
    levelSelect.appendChild(opt);
  }
  levelSelect.addEventListener('change', () => {
    setLevel(levelSelect.value as LogLevel);
    repaint();
  });

  const clearBtn = el('button', {
    class: 'sztb-btn',
    text: '清空',
    attrs: { type: 'button' },
    on: {
      click: () => {
        clearLog();
        repaint();
      },
    },
  });

  const copyBtn = el('button', {
    class: 'sztb-btn',
    text: '复制全文',
    attrs: { type: 'button' },
    on: {
      click: () => {
        void copyAll(ctx);
      },
    },
  });

  const pre = el('div', { class: 'sztb-log' });
  const emptyHint = el('div', { class: 'sztb-log-empty' });
  const wrap = el(
    'div',
    { class: 'sztb-log-wrap' },
    el('div', { class: 'sztb-toolbar' }, levelSelect, clearBtn, copyBtn),
    pre,
    emptyHint,
  );
  root.appendChild(wrap);

  /**
   * 「粘底」判定：滚动条在底部（留 8px 容差）。
   * 用户往上翻看历史时 autoScroll 变 false，新日志就不会把他拽回底部。
   */
  const AT_BOTTOM_SLACK = 8;
  /** 跟随开关：用户往上翻即关，自己滑回底部即开 */
  let autoScroll = true;
  /** 停留态下记住的位置 —— 切走再切回来要回到这里，而不是被弹回顶部 */
  let lastTop = 0;
  /** 上一次观测到的可见性（隐藏时 clientHeight 是 0） */
  let visible = false;
  const atBottom = (): boolean =>
    pre.scrollTop + pre.clientHeight >= pre.scrollHeight - AT_BOTTOM_SLACK;

  pre.addEventListener('scroll', () => {
    // ⚠️ 隐藏时（`.sztb-pane { display:none }`，见 style.css:194）clientHeight 与
    // scrollHeight 都是 0，`atBottom()` 会退化成 true，把用户的「停留」悄悄改回「跟随」。
    // 用户 m01302 要求「切换悬浮窗页面不影响状态」，所以不可见时一律不更新状态。
    if (pre.clientHeight === 0) return;
    lastTop = pre.scrollTop;
    autoScroll = atBottom();
  });

  /** 滚到底（新日志到达且用户本来就在底部时调用） */
  function scrollToBottom(): void {
    pre.scrollTop = pre.scrollHeight;
  }

  /**
   * 切回日志页 / 展开面板时恢复现场（用户 m01302）：
   * 跟随态 → 直接滚到底；停留态 → 回到用户上次看的那一行。
   */
  function restoreScroll(): void {
    if (autoScroll) scrollToBottom();
    else pre.scrollTop = Math.min(lastTop, pre.scrollHeight);
  }

  function line(entry: LogEntry): HTMLElement {
    return el('div', {
      class: 'sztb-log-line',
      text: formatEntry(entry),
      data: { level: entry.level, seq: String(entry.seq) },
    });
  }

  /**
   * 空态文案：让用户分得清「真的没日志」和「被等级过滤了」。
   * v0.9 起 core/log 一律入缓冲，所以「被过滤掉几条」是真实可算的。
   */
  function syncEmptyHint(): void {
    const count = pre.childElementCount;
    pre.style.display = count === 0 ? 'none' : '';
    emptyHint.style.display = count === 0 ? '' : 'none';
    if (count > 0) return;

    const buffered = rawCount();
    emptyHint.textContent =
      buffered === 0
        ? '暂无日志。'
        : `当前没有等级 ≥ ${getLevel()} 的日志（缓冲里另有 ${buffered} 条被过滤掉了）。`;
  }

  // 可见行按 seq 递增。等级不变时，缓冲只会从头部淘汰、从尾部追加。
  let cursor = 0;
  function syncRows(): boolean {
    const batch = readSince(cursor);
    cursor = batch.cursor;
    let changed = false;
    while (pre.firstElementChild && Number(pre.firstElementChild.getAttribute('data-seq')) < batch.firstSeq) {
      changed = true;
      pre.firstElementChild.remove();
    }
    if (batch.rows.length) {
      const fragment = document.createDocumentFragment();
      for (const entry of batch.rows) fragment.appendChild(line(entry));
      pre.appendChild(fragment);
      changed = true;
    }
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
    clear(pre);
    syncRows();
    autoScroll = stick || !pre.childElementCount;
    restoreScroll();
  }

  // 空列表会隐藏 pre，观察外层才能在首次打开空日志页时开始接收更新。
  const sizeObserver = new ResizeObserver(() => {
    const nowVisible = wrap.clientHeight > 0;
    if (nowVisible === visible) return;
    visible = nowVisible;
    cancelPending();
    if (visible) {
      syncRows();
      restoreScroll();
    }
  });
  sizeObserver.observe(wrap);

  // 隐藏时只保留核心缓冲。可见时每帧至多合并一次，避免逐条强制布局。
  const off = subscribe(() => {
    if (!visible || frame !== null) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      if (syncRows() && autoScroll) scrollToBottom();
    });
  });

  return () => {
    cancelPending();
    sizeObserver.disconnect();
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
