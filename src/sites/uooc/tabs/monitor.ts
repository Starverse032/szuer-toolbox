/**
 * UOOC 的【答题审核】工作台（保持 id `uooc:monitor` 以兼容跳转锚点）。
 *
 * 课程树与接管提示流已归位到【学习】工作台，本页专心负责：
 *   1. 概览卡：进度条 + 实时耗时/Token 统计 + 可点击 KPI 状态过滤胶囊
 *   2. 批量操作：仅重试失败题 / 应用全部建议 / 保存草稿 / 恢复草稿 / 撤销 / 复制 Markdown / 提交
 *   3. 题目审核卡片：左侧语义状态色条 + 单行答案速览 + 展开详情与快捷操作
 */

import { copyText } from '../../../common/utils/clipboard.ts';
import { el } from '../../../common/utils/dom.ts';
import type { TabContext, TabRegistration } from '../../types.ts';
import { SITE_ID } from '../settings.ts';
import {
  QUIZ_PHASE_TEXT,
  QUESTION_STATUS_TEXT,
  monitorState,
  subscribeMonitor,
  type QuestionProgress,
} from '../ai/monitor.ts';
import {
  applyReviewedAnswer, isQuizRunning, markReviewedAnswer, quizTidOnPage, runQuizAnswer,
  subscribeQuizRun, undoReviewedAnswers,
} from '../ai/index.ts';
import { currentReview, locateReviewQuestion, saveReviewDraft } from '../ai/review.ts';
import { isAnswerable } from '../ai/paper.ts';

type FilterMode = 'all' | 'attention' | 'answered' | 'review' | 'failed' | 'unsupported';
type QuizProgress = NonNullable<ReturnType<typeof monitorState>['quiz']>;
type ReviewEntries = NonNullable<ReturnType<typeof currentReview>>['entries'];

/** 导出为纯函数，便于单测：把当前审核结果格式化为可读 Markdown 汇总。 */
export function formatReviewMarkdown(
  quiz: QuizProgress,
  entries?: ReviewEntries,
): string {
  const lines = [
    `# UOOC 测验答题汇总（tid: ${quiz.tid}）`,
    '',
    `- 状态：${QUIZ_PHASE_TEXT[quiz.phase]}（${quiz.done}/${quiz.total}）`,
  ];
  if (quiz.courseLabel) lines.push(`- 所属课程：${quiz.courseLabel}`);
  lines.push('');
  for (const q of quiz.questions) {
    const entry = entries?.get(q.qid);
    const ans = q.answer || entry?.suggestion || '（无）';
    const flag = q.incomplete ? ' · 未填完整' : '';
    lines.push(`### 第 ${q.no} 题（${q.typeText || '题目'}）· ${QUESTION_STATUS_TEXT[q.status]}${flag}`);
    lines.push(`- **答案**：${ans}`);
    if (entry?.suggestion && entry.suggestion !== q.answer) {
      lines.push(`- **AI 建议**：${entry.suggestion}`);
    }
    if (q.explanation) lines.push(`- **说明**：${q.explanation}`);
    if (q.note) lines.push(`- **备注**：${q.note}`);
    lines.push('');
  }
  return lines.join('\n').trim();
}

const REVIEW_CSS = `
.sztb-review { display: flex; flex-direction: column; gap: 9px; container-type: inline-size; }
.sztb-review-actions { display: flex; flex-wrap: wrap; gap: 5px; }
.sztb-review-list { display: grid; gap: 6px; }
@container (min-width: 560px) { .sztb-review-list { grid-template-columns: repeat(2, minmax(0, 1fr)); align-items: start; } }
.sztb-review-row {
  border: 1px solid var(--sztb-border);
  border-left: 3px solid var(--sztb-border-strong);
  border-radius: 8px;
  background: var(--sztb-surface);
  overflow: hidden;
}
.sztb-review-row[data-status="answered"] { border-left-color: var(--sztb-ok); }
.sztb-review-row[data-status="review"] { border-left-color: var(--sztb-warn); }
.sztb-review-row[data-status="failed"] { border-left-color: var(--sztb-danger); }
.sztb-review-row[data-status="pending"] { border-left-color: var(--sztb-accent); }
.sztb-review-row[data-incomplete="true"] { border-left-color: var(--sztb-danger); }
.sztb-review-row > summary {
  cursor: pointer;
  padding: 7px 9px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  font-size: calc(12px * var(--sztb-font-scale, 1));
  list-style: none;
  user-select: none;
}
.sztb-review-row > summary::-webkit-details-marker { display: none; }
.sztb-review-row > summary:hover { background: var(--sztb-bg-alt); }
.sztb-review-no { font-weight: 600; font-variant-numeric: tabular-nums; }
.sztb-review-preview {
  flex: 1 1 100%;
  color: var(--sztb-text-dim);
  font-size: 11.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sztb-review-detail {
  padding: 7px 9px 9px;
  border-top: 1px solid var(--sztb-border);
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.sztb-review-body { margin: 0; font-size: 12px; white-space: pre-wrap; overflow-wrap: anywhere; color: var(--sztb-text); }
.sztb-review-sources { margin: 0; padding-left: 16px; font-size: 11.5px; }
.sztb-review-sources a { color: var(--sztb-accent); text-decoration: none; }
.sztb-review-sources a:hover { text-decoration: underline; }
.sztb-review-status { font-size: 12px; color: var(--sztb-text-dim); white-space: pre-line; line-height: 1.5; }
`;

function statusTone(status: QuestionProgress['status'], incomplete: boolean): 'ok' | 'warn' | 'error' | 'accent' | 'neutral' {
  if (incomplete || status === 'failed') return 'error';
  if (status === 'review') return 'warn';
  if (status === 'answered') return 'ok';
  if (status === 'pending') return 'accent';
  return 'neutral';
}

function previewText(q: QuestionProgress, suggestion?: string): string {
  const ans = q.answer || suggestion || '';
  if (!ans) return q.note || '尚无答案';
  const clean = ans.replace(/\s+/g, ' ').trim();
  const prefix = q.answer ? '' : '建议：';
  return clean.length > 64 ? `${prefix}${clean.slice(0, 64)}…` : `${prefix}${clean}`;
}

export const UOOC_MONITOR_TAB: TabRegistration = {
  id: `${SITE_ID}:monitor`,
  title: '答题审核',
  order: 220,
  css: REVIEW_CSS,
  mount(root: HTMLElement, ctx: TabContext): () => void {
    const summary = el('div', { class: 'sztb-review-status', attrs: { role: 'status' } });
    const feedback = el('div', { class: 'sztb-review-status', attrs: { role: 'status' } });
    const progressFill = el('div', { class: 'sztb-bar-fill' });
    const progressBar = el('div', { class: 'sztb-bar', attrs: { role: 'progressbar', 'aria-label': '试卷处理进度' } }, progressFill);
    const phasePill = el('span', { class: 'sztb-pill', text: '待命' });
    const list = el('div', { class: 'sztb-review-list' });
    const emptyBox = el('div', { class: 'sztb-empty', text: '打开测验并点击「AI 答题 → 开始作答」后，这里会实时列出逐题结果。' });

    let activeFilter: FilterMode = 'all';
    const filterButtons = new Map<FilterMode, HTMLButtonElement>();
    const filterBar = el('div', { class: 'sztb-kpi-row', attrs: { role: 'group', 'aria-label': '按状态筛选题目' } });

    const FILTER_DEFS: readonly [FilterMode, string][] = [
      ['all', '全部'],
      ['attention', '需处理'],
      ['answered', '已回填'],
      ['review', '待核对'],
      ['failed', '失败'],
      ['unsupported', '不支持'],
    ];

    for (const [mode, label] of FILTER_DEFS) {
      const btn = el('button', {
        class: 'sztb-pill',
        text: `${label} 0`,
        attrs: { type: 'button', 'aria-pressed': String(mode === activeFilter) },
        on: {
          click: () => {
            activeFilter = mode;
            for (const [m, b] of filterButtons) b.setAttribute('aria-pressed', String(m === mode));
            draw();
          },
        },
      });
      filterButtons.set(mode, btn);
      filterBar.appendChild(btn);
    }

    let busy = false;
    let disposed = false;
    let startedAt = 0;
    let timer: number | undefined;

    const action = (
      text: string,
      run: () => string | void | Promise<string | void>,
      variant?: 'primary' | 'danger' | 'soft',
      size: 'sm' | 'md' = 'sm',
    ): HTMLButtonElement =>
      el('button', {
        class: 'sztb-btn',
        text,
        attrs: {
          type: 'button',
          ...(variant ? { 'data-variant': variant } : {}),
          ...(size === 'sm' ? { 'data-size': 'sm' } : {}),
        },
        on: {
          click: () => {
            if (busy || disposed) return;
            busy = true;
            feedback.textContent = '';
            draw();
            void Promise.resolve().then(run).then((message) => {
              if (!disposed && message !== undefined) feedback.textContent = message;
            }).catch((err: unknown) => {
              if (!disposed) feedback.textContent = err instanceof Error ? err.message : String(err);
            }).finally(() => {
              busy = false;
              if (!disposed) draw();
            });
          },
        },
      });

    const runReview = async (intent: 'draft' | 'submit' | { ids: readonly string[] }): Promise<string | void> => {
      const tid = quizTidOnPage();
      if (tid === null) return '请先打开一张试卷';
      await runQuizAnswer(tid, ctx.host, undefined, intent);
    };

    const retry = action('重试失败题', async () => {
      const failed = monitorState().quiz?.questions.filter((q) => q.status === 'failed') ?? [];
      if (failed.length === 0) return '没有失败题';
      const entries = currentReview()?.entries;
      const ids: string[] = [];
      let reapplied = 0;
      for (const q of failed) {
        if (entries?.get(q.qid)?.suggestion === undefined) ids.push(q.qid);
        else if (await applyReviewedAnswer(q.qid, ctx.host)) reapplied += 1;
      }
      if (ids.length > 0) return runReview({ ids });
      return reapplied > 0 ? `已重新回填 ${reapplied} 道题` : '已有建议未能回填，请定位原题检查';
    });

    const applyAll = action('应用全部建议', async () => {
      const quiz = monitorState().quiz;
      const entries = currentReview()?.entries;
      if (!quiz || !entries) return '暂无可应用的建议';
      const candidates = quiz.questions.filter((q) => q.status === 'review' && entries.get(q.qid)?.suggestion !== undefined);
      if (candidates.length === 0) return '没有待核对且带建议的题目';
      let appliedCount = 0;
      for (const q of candidates) {
        if (await applyReviewedAnswer(q.qid, ctx.host)) appliedCount += 1;
      }
      return appliedCount > 0 ? `已应用 ${appliedCount}/${candidates.length} 道题的建议` : '未能应用任何建议，请定位原题核对';
    }, 'soft');

    const save = action('保存草稿', async () => {
      const review = currentReview();
      if (review === null) return '请先生成答案';
      const count = await saveReviewDraft(review);
      return count > 0 ? `已将 ${count} 道题的建议保存到本机` : '没有可保存的建议';
    });
    const restore = action('恢复草稿', () => runReview('draft'));
    const undo = action('撤销回填', () => {
      const count = undoReviewedAnswers();
      return count > 0 ? `已恢复 ${count} 道题的原答案` : '没有可撤销的回填，或页面答案已被修改';
    });
    const copyMd = action('复制 Markdown', async () => {
      const quiz = monitorState().quiz;
      if (!quiz || quiz.questions.length === 0) return '当前没有可导出的题目';
      const res = await copyText(formatReviewMarkdown(quiz, currentReview()?.entries));
      return res.ok ? '已复制 Markdown 答题汇总到剪贴板' : `复制失败：${res.detail}`;
    });
    const submit = action('提交当前答案', () => runReview('submit'), 'danger', 'md');

    const headerCard = el(
      'section',
      { class: 'sztb-card' },
      el('div', { class: 'sztb-card-head' }, el('span', { class: 'sztb-card-title', text: '答题审核' }), phasePill),
      summary,
      progressBar,
      filterBar,
      el('div', { class: 'sztb-review-actions' }, retry, applyAll, save, restore, undo, copyMd, submit),
      feedback,
    );

    const wrap = el('div', { class: 'sztb-review' }, headerCard, emptyBox, list);
    root.appendChild(wrap);

    function createRow(qid: string) {
      const noEl = el('span', { class: 'sztb-review-no' });
      const typePill = el('span', { class: 'sztb-pill' });
      const statusPill = el('span', { class: 'sztb-pill' });
      const previewEl = el('span', { class: 'sztb-review-preview' });
      const title = el('summary', {}, noEl, typePill, statusPill, previewEl);

      const body = el('p', { class: 'sztb-review-body' });
      const sources = el('ul', { class: 'sztb-review-sources', attrs: { hidden: true } });
      const locate = action('定位原题', () => { if (!locateReviewQuestion(qid)) return '当前页面找不到该题'; });
      const generate = action('重新生成', () => runReview({ ids: [qid] }));
      const apply = action('应用建议', async () => (await applyReviewedAnswer(qid, ctx.host))
        ? '已将建议写入页面' : '未应用，页面答案可能已变动', 'soft');
      const approve = action('标记已核对', () => markReviewedAnswer(qid) ? '已标记' : '请先在页面上完整填写该题');
      const undoOne = action('撤销', () => undoReviewedAnswers(qid) > 0 ? '已恢复原答案' : '页面答案已变动，无法撤销');

      const node = el(
        'details',
        { class: 'sztb-review-row' },
        title,
        el('div', { class: 'sztb-review-detail' }, body, sources, el('div', { class: 'sztb-review-actions' }, locate, generate, apply, approve, undoOne)),
      );
      return {
        node, noEl, typePill, statusPill, previewEl, body, sources,
        locate, generate, apply, approve, undoOne,
        citations: undefined as QuestionProgress['citations'],
      };
    }

    const rows = new Map<string, ReturnType<typeof createRow>>();
    let tid = '';
    let countedQuestions: readonly QuestionProgress[] | undefined;
    const counts = { answered: 0, review: 0, failed: 0, unsupported: 0, pending: 0, skipped: 0, attention: 0 };

    function matchesFilter(q: QuestionProgress): boolean {
      if (activeFilter === 'all') return true;
      if (activeFilter === 'attention') return q.incomplete || q.status === 'review' || q.status === 'failed';
      return q.status === activeFilter;
    }

    function draw(summaryOnly = false): void {
      const quiz = monitorState().quiz;
      const review = currentReview();
      const running = isQuizRunning();
      const disabled = running || busy;

      if (running && timer === undefined) {
        startedAt = Date.now();
        timer = window.setInterval(() => draw(true), 1000);
      } else if (!running && timer !== undefined) {
        window.clearInterval(timer);
        timer = undefined;
        startedAt = 0;
      }

      if ((quiz?.tid ?? '') !== tid) {
        tid = quiz?.tid ?? '';
        rows.clear();
        list.replaceChildren();
      }

      const questions = quiz?.questions ?? [];
      if (countedQuestions !== questions) {
        countedQuestions = questions;
        counts.answered = counts.review = counts.failed = counts.unsupported = counts.pending = counts.skipped = counts.attention = 0;
        for (const q of questions) {
          counts[q.status] += 1;
          if (q.incomplete || q.status === 'review' || q.status === 'failed') counts.attention += 1;
        }
      }

      const execution = quiz?.execution;
      const executionText = execution === undefined ? '' : ` · 请求 ${execution.requests}${execution.budget > 0 ? `/${execution.budget}` : ''}` +
        (execution.usageResponses > 0 ? ` · ${execution.totalTokens} token` : '') +
        (execution.searches || execution.fetches ? ` · 搜索 ${execution.searches} / 抓取 ${execution.fetches}` : '');
      const activity = execution?.phase === 'requesting' ? ' · 请求模型' : execution?.phase === 'retrying'
        ? ' · 等待重试' : execution?.phase === 'parsing' ? ' · 解析答案' : execution?.phase === 'cache' ? ' · 命中缓存' : '';

      phasePill.textContent = quiz === null ? '待命' : QUIZ_PHASE_TEXT[quiz.phase];
      phasePill.dataset['tone'] = quiz === null ? 'neutral' : running ? 'ok' : quiz.phase === 'error' ? 'error' : 'accent';

      const text = quiz === null
        ? '打开测验后开始作答，或恢复本机草稿。'
        : `${quiz.done}/${quiz.total} 已处理${executionText}${running ? activity : ''}` +
          (startedAt ? ` · ${Math.floor((Date.now() - startedAt) / 1000)}s` : '') +
          (quiz.courseLabel ? `\n所属课程：${quiz.courseLabel}` : '') +
          (quiz.hasCourseContext || quiz.referenceFileName
            ? `\n课程资料：${[quiz.hasCourseContext ? '文字资料' : '', quiz.referenceFileName].filter(Boolean).join('、')}` : '') +
          (quiz.message ? `\n${quiz.message}` : '');
      if (summary.textContent !== text) summary.textContent = text;
      if (summaryOnly) return;

      const pct = quiz && quiz.total > 0 ? Math.round((quiz.done / quiz.total) * 100) : 0;
      progressFill.style.width = `${pct}%`;

      filterButtons.get('all')!.textContent = `全部 ${questions.length}`;
      filterButtons.get('attention')!.textContent = `需处理 ${counts.attention}`;
      filterButtons.get('answered')!.textContent = `已回填 ${counts.answered}`;
      filterButtons.get('review')!.textContent = `待核对 ${counts.review}`;
      filterButtons.get('failed')!.textContent = `失败 ${counts.failed}`;
      filterButtons.get('unsupported')!.textContent = `不支持 ${counts.unsupported}`;

      const entries = review?.entries;
      const hasReviewSuggestion = entries !== undefined && questions.some((q) => q.status === 'review' && entries.get(q.qid)?.suggestion !== undefined);
      retry.disabled = disabled || entries === undefined || counts.failed === 0;
      applyAll.disabled = disabled || !hasReviewSuggestion;
      restore.disabled = disabled;
      save.disabled = disabled || entries === undefined || ![...entries.values()].some((entry) => entry.suggestion !== undefined);
      undo.disabled = disabled || entries === undefined || ![...entries.values()].some((entry) => entry.applied !== undefined);
      copyMd.disabled = questions.length === 0;
      submit.disabled = disabled || entries === undefined || entries.size === 0;

      emptyBox.hidden = questions.length > 0;
      const activeIds = new Set(questions.map((q) => q.qid));
      for (const [id, row] of rows) {
        if (!activeIds.has(id)) {
          row.node.remove();
          rows.delete(id);
        }
      }

      for (const q of questions) {
        let row = rows.get(q.qid);
        if (row === undefined) {
          row = createRow(q.qid);
          rows.set(q.qid, row);
          list.appendChild(row.node);
        }
        const entry = entries?.get(q.qid);
        row.node.hidden = !matchesFilter(q);
        row.node.dataset['status'] = q.status;
        row.node.dataset['incomplete'] = String(q.incomplete);
        row.noEl.textContent = `#${q.no}`;
        row.typePill.textContent = q.typeText || '题目';
        row.statusPill.textContent = QUESTION_STATUS_TEXT[q.status] + (q.incomplete ? ' · 未填完整' : '');
        row.statusPill.dataset['tone'] = statusTone(q.status, q.incomplete === true);
        const preview = previewText(q, entry?.suggestion);
        if (row.previewEl.textContent !== preview) row.previewEl.textContent = preview;

        const details = [
          q.answer ? `答案：${q.answer}` : '',
          entry?.suggestion && entry.suggestion !== q.answer ? `AI 建议：${entry.suggestion}` : '',
          q.samples.length > 0 ? `采样：${q.samples.map((value) => value ?? '无有效答案').join(' / ')}` : '',
          q.cached ? '来源：本地缓存' : '',
          q.explanation ? `说明：${q.explanation}` : '',
          q.note ? `备注：${q.note}` : '',
        ].filter(Boolean).join('\n');
        if (row.body.textContent !== details) row.body.textContent = details;

        if (row.citations !== q.citations) {
          row.citations = q.citations;
          const citations = q.citations ?? [];
          row.sources.hidden = citations.length === 0;
          row.sources.replaceChildren(...citations.map(({ url, title }) => el('li', {},
            el('a', { text: title || url, attrs: { href: url, target: '_blank', rel: 'noopener noreferrer' } }))));
        }

        row.locate.disabled = entry === undefined;
        row.generate.disabled = disabled || entry === undefined || !isAnswerable(entry.question.kind);
        row.apply.disabled = disabled || entry?.suggestion === undefined;
        row.approve.disabled = disabled || entry === undefined;
        row.undoOne.disabled = disabled || entry?.applied === undefined;
      }
    }

    draw();
    let frame: number | null = null;
    const onChange = (): void => {
      if (frame !== null) return;
      frame = window.requestAnimationFrame(() => {
        frame = null;
        draw();
      });
    };
    const offs = [subscribeMonitor(onChange), subscribeQuizRun(onChange)];
    return () => {
      disposed = true;
      window.clearInterval(timer);
      if (frame !== null) window.cancelAnimationFrame(frame);
      for (const off of offs) off();
    };
  },
};
