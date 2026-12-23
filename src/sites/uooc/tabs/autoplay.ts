/**
 * UOOC 的【学习】工作台（保持 id `uooc:autoplay` 以兼容记忆键与外部定位）。
 *
 * 合并了原「接管 / 视频 / 等待」三个碎片标签页以及原「监视」页里的课程树与提示流：
 *   1. 课程接管控制台 + 实时进度条
 *   2. 当前视频快捷状态条（播放/暂停、进度、倍速、静音切换）
 *   3. 播放器与视频弹题开关（二倍速 / 静音 / 防暂停 / 自动提交视频小题）
 *   4. 接管策略与等待参数（折叠卡片，摘要动态展示毫秒值）
 *   5. 任务目录与提示历史（折叠卡片，运行或有提示时展开）
 */

import { el } from '../../../common/utils/dom.ts';
import { renderSiteSettings } from '../../../common/ui/widgets/settings-form.ts';
import type { TabContext, TabRegistration } from '../../types.ts';
import { isStandaloneQuizPage } from '../ai/index.ts';
import { monitorState, subscribeMonitor } from '../ai/monitor.ts';
import { isCurrentRow, type CourseRow } from '../catalog.ts';
import { clockText, noticeList, subscribeNotice, type Notice } from '../notice.ts';
import { GROUP, SITE_ID, holdAfterMs, waitBeforeMs, waitTimeoutMs } from '../settings.ts';
import { subscribeTakeover, takeoverStart, takeoverStatus, takeoverStop } from '../takeover.ts';

const KIND_MARK: Record<Notice['kind'], string> = {
  info: '·',
  success: '✔',
  warn: '!',
  error: '✘',
};

function fmtClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const total = Math.floor(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function fmtSec(ms: number): string {
  const sec = ms / 1000;
  return `${Number.isInteger(sec) ? sec : sec.toFixed(1)}s`;
}

function courseTree(rows: readonly CourseRow[], currentId: string | null): HTMLElement {
  const box = el('div', { class: 'sztb-tree' });
  for (const row of rows) {
    const mark = row.done === null ? '　' : row.done ? '✅' : '⬜';
    const type = row.typeName === '' ? '' : `[${row.typeName}] `;
    const line = el('div', {
      class: 'sztb-tree-row',
      attrs: { 'data-depth': String(row.depth), 'data-current': String(isCurrentRow(row, currentId)) },
    });
    if (row.depth > 0) line.style.paddingLeft = `${4 + row.depth * 14}px`;
    line.appendChild(el('span', { class: 'sztb-tree-mark', text: mark }));
    line.appendChild(el('span', { text: `${type}${row.label}` }));
    box.appendChild(line);
  }
  return box;
}

function findActiveVideo(): HTMLVideoElement | null {
  const direct = document.querySelector<HTMLVideoElement>('video');
  if (direct) return direct;
  for (const frame of document.querySelectorAll('iframe')) {
    try {
      const inner = frame.contentDocument?.querySelector<HTMLVideoElement>('video');
      if (inner) return inner;
    } catch {
      /* 忽略跨域 iframe */
    }
  }
  return null;
}

/** 固定 id：`ctx.host.activateTab()` 与测试都用它，别在别处写裸字符串 */
export const UOOC_AUTOPLAY_TAB: TabRegistration = {
  id: `${SITE_ID}:autoplay`,
  title: '学习',
  order: 200,
  mount(root: HTMLElement, ctx: TabContext): () => void {
    // ── 卡片 1：课程接管控制台 ──
    const runBadge = el('span', { class: 'sztb-pill', text: '空闲' });
    const startBtn = el('button', {
      class: 'sztb-btn',
      text: '开始接管',
      attrs: { type: 'button', 'data-variant': 'primary' },
    });
    const stopBtn = el('button', {
      class: 'sztb-btn',
      text: '停止接管',
      attrs: { type: 'button', 'data-variant': 'danger' },
    });
    startBtn.addEventListener('click', () => {
      if (isStandaloneQuizPage()) {
        ctx.host.activateTab('uooc:ai');
        return;
      }
      takeoverStart(ctx.host);
    });
    stopBtn.addEventListener('click', () => takeoverStop());

    const statusLine = el('div', { class: 'sztb-field-desc', attrs: { role: 'status' } });
    const progressWrap = el('div', { class: 'sztb-field', attrs: { hidden: true } });
    const progressLabel = el('div', { class: 'sztb-field-desc' });
    const progressFill = el('div', { class: 'sztb-bar-fill' });
    progressWrap.append(progressLabel, el('div', { class: 'sztb-bar' }, progressFill));

    const controlCard = el(
      'section',
      { class: 'sztb-card' },
      el('div', { class: 'sztb-card-head' }, el('span', { class: 'sztb-card-title', text: '课程接管' }), runBadge),
      statusLine,
      progressWrap,
      el('div', { class: 'sztb-toolbar' }, startBtn, stopBtn),
    );

    // ── 卡片 2：当前视频快捷状态条 ──
    const videoBadge = el('span', { class: 'sztb-pill', text: '未检测' });
    const videoMeta = el('div', { class: 'sztb-field-desc', text: '当前页面未检测到视频播放器。' });
    const playToggleBtn = el('button', {
      class: 'sztb-btn',
      text: '播放',
      attrs: { type: 'button', 'data-size': 'sm', disabled: true },
    });
    const muteToggleBtn = el('button', {
      class: 'sztb-btn',
      text: '静音',
      attrs: { type: 'button', 'data-size': 'sm', disabled: true },
    });
    playToggleBtn.addEventListener('click', () => {
      const video = findActiveVideo();
      if (!video) return;
      if (video.paused) void video.play().catch(() => undefined);
      else video.pause();
      syncVideo();
    });
    muteToggleBtn.addEventListener('click', () => {
      const video = findActiveVideo();
      if (!video) return;
      video.muted = !video.muted;
      syncVideo();
    });

    const videoCard = el(
      'section',
      { class: 'sztb-card' },
      el('div', { class: 'sztb-card-head' }, el('span', { class: 'sztb-card-title', text: '当前视频' }), videoBadge),
      videoMeta,
      el('div', { class: 'sztb-toolbar' }, playToggleBtn, muteToggleBtn),
    );

    // ── 卡片 3：播放器与弹题增强 ──
    const playerCard = el('section', { class: 'sztb-card' });
    playerCard.appendChild(el('div', { class: 'sztb-card-title', text: '播放器与弹题' }));
    playerCard.appendChild(renderSiteSettings(SITE_ID, null, ctx, { onlyGroups: [GROUP.VIDEO] }));

    // ── 卡片 4：接管策略与等待参数（折叠） ──
    const waitMeta = el('span', { class: 'sztb-summary-meta' });
    const waitBody = el('div', { class: 'sztb-card-details-body' });
    waitBody.appendChild(renderSiteSettings(SITE_ID, null, ctx, { onlyGroups: [GROUP.TAKEOVER, GROUP.WAIT] }));
    const waitDetails = el(
      'details',
      { class: 'sztb-card-details' },
      el('summary', {}, el('span', { text: '接管策略与等待' }), waitMeta),
      waitBody,
    );

    const syncWaitMeta = (): void => {
      const text = `跳转 ${fmtSec(waitBeforeMs())} / 停留 ${fmtSec(holdAfterMs())} / 超时 ${fmtSec(waitTimeoutMs())}`;
      if (waitMeta.textContent !== text) waitMeta.textContent = text;
    };

    // ── 卡片 5：任务目录与提示流（折叠） ──
    const traceMeta = el('span', { class: 'sztb-summary-meta', text: '暂无记录' });
    const treeBox = el('div', { class: 'sztb-field' });
    const noticeBox = el('div', { class: 'sztb-field' });
    const traceDetails = el(
      'details',
      { class: 'sztb-card-details' },
      el('summary', {}, el('span', { text: '任务目录与提示流' }), traceMeta),
      el('div', { class: 'sztb-card-details-body' }, treeBox, noticeBox),
    );

    root.append(controlCard, videoCard, playerCard, waitDetails, traceDetails);

    let lastCourse: ReturnType<typeof monitorState>['course'] | undefined;
    let lastNotice: ReturnType<typeof noticeList> | undefined;
    let openedOnce = false;

    const syncTakeover = (): void => {
      const s = takeoverStatus();
      const standalone = isStandaloneQuizPage();
      startBtn.textContent = standalone ? '前往 AI 答题' : '开始接管';
      statusLine.textContent = standalone
        ? '当前是独立作业或试卷页。请切换到「AI 答题」点击开始作答；课程连播需返回学习页。'
        : s.text;
      runBadge.textContent = s.running ? '运行中' : standalone ? '独立试卷' : '空闲';
      runBadge.dataset['tone'] = s.running ? 'ok' : standalone ? 'accent' : 'neutral';
      startBtn.disabled = s.running;
      stopBtn.disabled = !s.running;
      if (s.running && !openedOnce) {
        traceDetails.open = true;
        openedOnce = true;
      }
    };

    const syncCourseAndNotices = (): void => {
      const course = monitorState().course;
      if (course !== lastCourse) {
        lastCourse = course;
        treeBox.replaceChildren();
        if (course === null) {
          progressWrap.hidden = true;
          treeBox.appendChild(el('div', { class: 'sztb-field-desc', text: '接管开始后将在此显示章节进度与任务树。' }));
        } else {
          const pct = course.total <= 0 ? 0 : Math.round((course.index / course.total) * 100);
          progressWrap.hidden = false;
          progressLabel.textContent = `${course.label}（${course.index}/${course.total} · ${pct}%）`;
          progressFill.style.width = `${pct}%`;
          if (course.rows !== undefined && course.rows.length > 0) {
            treeBox.appendChild(el('div', { class: 'sztb-group-title', text: '任务目录' }));
            treeBox.appendChild(courseTree(course.rows, course.currentId ?? null));
          }
        }
      }

      const items = noticeList();
      if (items !== lastNotice) {
        lastNotice = items;
        noticeBox.replaceChildren();
        noticeBox.appendChild(el('div', { class: 'sztb-group-title', text: `提示历史（${items.length}）` }));
        if (items.length === 0) {
          noticeBox.appendChild(el('div', { class: 'sztb-field-desc', text: '暂无提示记录。' }));
        } else {
          const list = el('div', { class: 'sztb-notices' });
          for (let i = items.length - 1; i >= 0; i -= 1) {
            const n = items[i]!;
            const row = el('div', { class: 'sztb-notice-row', data: { kind: n.kind } });
            row.append(
              el('span', { class: 'sztb-notice-time', text: clockText(n.at) }),
              el('span', { class: 'sztb-notice-kind', text: KIND_MARK[n.kind] }),
              el('span', { class: 'sztb-notice-text', text: n.count > 1 ? `${n.text}（×${n.count}）` : n.text }),
            );
            list.appendChild(row);
          }
          noticeBox.appendChild(list);
          if (!openedOnce && items.length > 0) {
            traceDetails.open = true;
            openedOnce = true;
          }
        }
      }

      const courseText = course ? `${course.index}/${course.total}` : '未开始';
      const meta = `进度 ${courseText} · ${items.length} 条提示`;
      if (traceMeta.textContent !== meta) traceMeta.textContent = meta;
    };

    const syncVideo = (): void => {
      const video = findActiveVideo();
      if (!video) {
        videoBadge.textContent = '未检测';
        videoBadge.dataset['tone'] = 'neutral';
        videoMeta.textContent = '当前页面未检测到视频播放器。';
        playToggleBtn.disabled = true;
        muteToggleBtn.disabled = true;
        return;
      }
      playToggleBtn.disabled = false;
      muteToggleBtn.disabled = false;
      const playing = !video.paused && !video.ended;
      videoBadge.textContent = video.ended ? '已播完' : playing ? '播放中' : '已暂停';
      videoBadge.dataset['tone'] = playing ? 'ok' : video.ended ? 'accent' : 'warn';
      const duration = Number.isFinite(video.duration) && video.duration > 0 ? fmtClock(video.duration) : '--:--';
      videoMeta.textContent =
        `${fmtClock(video.currentTime)} / ${duration} · ${video.playbackRate.toFixed(1)}× · ${video.muted ? '已静音' : '有声'}`;
      playToggleBtn.textContent = playing ? '暂停' : '播放';
      muteToggleBtn.textContent = video.muted ? '取消静音' : '静音';
    };

    syncTakeover();
    syncCourseAndNotices();
    syncWaitMeta();
    syncVideo();

    let frame: number | null = null;
    const scheduleSync = (): void => {
      if (frame !== null) return;
      frame = window.requestAnimationFrame(() => {
        frame = null;
        syncTakeover();
        syncCourseAndNotices();
      });
    };

    const offTakeover = subscribeTakeover(scheduleSync);
    const offMonitor = subscribeMonitor(scheduleSync);
    const offNotice = subscribeNotice(scheduleSync);
    const timer = window.setInterval(() => {
      if (document.hidden || root.dataset['active'] !== 'true') return;
      syncVideo();
      syncWaitMeta();
    }, 1500);
    window.addEventListener('popstate', scheduleSync);
    window.addEventListener('hashchange', scheduleSync);

    return () => {
      offTakeover();
      offMonitor();
      offNotice();
      if (frame !== null) window.cancelAnimationFrame(frame);
      window.clearInterval(timer);
      window.removeEventListener('popstate', scheduleSync);
      window.removeEventListener('hashchange', scheduleSync);
    };
  },
};
