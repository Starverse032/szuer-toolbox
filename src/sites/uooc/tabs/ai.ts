/**
 * UOOC 的【AI 答题】工作台（保持 id `uooc:ai` 以兼容锚点定位与测试）。
 *
 * 三段式结构：
 *   1. 当前测验操作卡（开始作答 / 恢复草稿 / 停止 AI / 查看审核 + 实时进度条）
 *   2. 模型方案与课程资料卡（下拉选择 + 状态徽章 + 「配置模型 →」直达全局设置）
 *   3. 测验提醒与作答策略
 */

import { el } from '../../../common/utils/dom.ts';
import { renderSiteSettings } from '../../../common/ui/widgets/settings-form.ts';
import type { TabContext, TabRegistration } from '../../types.ts';
import { isQuizRunning, isStandaloneQuizPage, preExamNoticeOpen, quizTidOnPage, runQuizAnswer, stopQuizAnswer, subscribeQuizRun } from '../ai/index.ts';
import { isLocalBridgeEndpoint, validateLlmEndpoint } from '../ai/llm.ts';
import { isDeepSeekEndpoint } from '../ai/deepseek.ts';
import { monitorState, QUIZ_PHASE_TEXT, subscribeMonitor } from '../ai/monitor.ts';
import { mountRunnerSettings } from '../ai/runner-settings.ts';
import {
  AI_MODEL_CONFIG_ANCHOR, INVALID_MODEL_CONFIG_MESSAGE, aiProfileEditorDirty, revealInvalidModelConfig,
  subscribeAiProfileViews, syncAiProfileViews,
} from '../ai/model-config.ts';
import {
  GROUP, SITE_ID, activeAiProfile, aiConfig, aiProfiles, courseReferenceFile, courseReferenceText,
  referenceCourseId, selectAiProfile,
} from '../settings.ts';
import type { AiProfile } from '../settings.ts';

function button(text: string, click: (event: MouseEvent) => void, variant?: 'primary' | 'danger' | 'soft', size?: 'sm'): HTMLButtonElement {
  return el('button', {
    class: 'sztb-btn',
    text,
    attrs: {
      type: 'button',
      ...(variant ? { 'data-variant': variant } : {}),
      ...(size ? { 'data-size': size } : {}),
    },
    on: { click },
  });
}

function hint(text = '', live = false): HTMLDivElement {
  return el('div', { class: 'sztb-field-desc', text, attrs: live ? { role: 'status' } : {} });
}

function profileUsable(profile: AiProfile): boolean {
  return validateLlmEndpoint(profile.baseUrl).url !== undefined && profile.model.trim() !== '';
}

export const UOOC_AI_TAB: TabRegistration = {
  id: `${SITE_ID}:ai`,
  title: 'AI 答题',
  order: 210,
  mount(root: HTMLElement, ctx: TabContext): () => void {
    let disposed = false;
    const status = hint('', true);
    const progressFill = el('div', { class: 'sztb-bar-fill' });
    const progressWrap = el('div', { class: 'sztb-bar', attrs: { hidden: true } }, progressFill);

    // ── 卡片 2：模型方案与课程资料 ──
    const profileBadge = el('span', { class: 'sztb-pill', text: '未配置' });
    const profileSelect = el('select', {
      class: 'sztb-select',
      attrs: { id: 'sztb-ai-active-profile', 'aria-label': '选择模型配置' },
    });
    const configStatus = hint('', true);
    const refSummary = el('div', { class: 'sztb-kpi-row', attrs: { hidden: true } });
    const jumpConfigBtn = button(
      '配置模型 →',
      () => ctx.host.activateTab('common:settings', '#sztb-global-model-config'),
      'soft',
      'sm',
    );
    const configSection = el(
      'section',
      { class: 'sztb-card', attrs: { id: AI_MODEL_CONFIG_ANCHOR } },
      el('div', { class: 'sztb-card-head' }, el('span', { class: 'sztb-card-title', text: '模型方案' }), profileBadge),
      profileSelect,
      el('div', { class: 'sztb-toolbar' }, jumpConfigBtn),
      refSummary,
      configStatus,
    );

    function refreshProfiles(): void {
      const profiles = aiProfiles();
      const active = activeAiProfile();
      profileSelect.replaceChildren(...profiles.map((item) => el('option', {
        text: profileUsable(item) ? item.name : `${item.name}（已失效）`,
        attrs: { value: item.id },
      })));
      profileSelect.value = active.id;
      const usable = aiConfig() !== null;
      const isLocal = isLocalBridgeEndpoint(active.baseUrl);
      const isDs = isDeepSeekEndpoint(active.baseUrl);
      profileSelect.setAttribute('aria-invalid', String(!usable));

      if (!usable) {
        profileBadge.textContent = '配置失效';
        profileBadge.dataset['tone'] = 'error';
      } else if (isLocal) {
        profileBadge.textContent = '本地桥接';
        profileBadge.dataset['tone'] = 'warn';
      } else if (isDs) {
        profileBadge.textContent = 'DeepSeek';
        profileBadge.dataset['tone'] = 'ok';
      } else {
        profileBadge.textContent = '已就绪';
        profileBadge.dataset['tone'] = 'ok';
      }

      refSummary.replaceChildren();
      if (isDs && usable) {
        const cid = referenceCourseId();
        const file = courseReferenceFile(cid);
        const text = courseReferenceText(cid);
        refSummary.hidden = false;
        refSummary.appendChild(
          el('span', {
            class: 'sztb-pill',
            text: file ? `已绑文件：${file.name}` : '未绑课程文件',
            data: { tone: file ? 'accent' : 'neutral' },
          }),
        );
        if (text) {
          refSummary.appendChild(
            el('span', { class: 'sztb-pill', text: `课程文字 ${text.length} 字`, data: { tone: 'accent' } }),
          );
        }
      } else {
        refSummary.hidden = true;
      }

      configStatus.dataset['kind'] = usable ? 'ok' : 'error';
      configStatus.textContent = usable ? '' : INVALID_MODEL_CONFIG_MESSAGE;
    }

    profileSelect.addEventListener('change', () => {
      if (aiProfileEditorDirty()) {
        profileSelect.value = activeAiProfile().id;
        configStatus.dataset['kind'] = 'error';
        configStatus.textContent = '请先到【全局设置】保存或取消当前模型配置修改。';
        return;
      }
      try {
        selectAiProfile(profileSelect.value);
        syncAiProfileViews();
        refreshProfiles();
        if (aiConfig() === null) revealInvalidModelConfig(ctx.host);
      } catch {
        profileSelect.value = activeAiProfile().id;
        configStatus.dataset['kind'] = 'error';
        configStatus.textContent = '无法切换模型配置，请检查脚本管理器的存储设置。';
      }
    });

    function start(mode?: 'draft'): void {
      const tid = quizTidOnPage();
      if (tid === null) {
        status.textContent = '请先打开一个测验。';
        return;
      }
      if (mode !== 'draft' && aiProfileEditorDirty()) {
        status.textContent = '请先到【全局设置】保存或取消当前模型配置修改。';
        return;
      }
      if (mode !== 'draft' && aiConfig() === null) {
        status.textContent = INVALID_MODEL_CONFIG_MESSAGE;
        revealInvalidModelConfig(ctx.host);
        return;
      }
      if (mode !== 'draft' && preExamNoticeOpen()) {
        status.textContent = '请先在页面上填写【考前说明】并点击【开始考试】，再回来点【开始作答】。';
        return;
      }
      if (mode !== 'draft' && isStandaloneQuizPage()) ctx.host.activateTab('uooc:monitor');
      void runQuizAnswer(tid, ctx.host, undefined, mode);
    }

    const runBadge = el('span', { class: 'sztb-pill', text: '待命' });
    const runBtn = button('开始作答', () => start(), 'primary');
    const restoreBtn = button('恢复草稿', () => start('draft'));
    const stopBtn = button('停止 AI', stopQuizAnswer, 'danger');
    const reviewBtn = button('答题审核 →', () => ctx.host.activateTab('uooc:monitor'), 'soft');

    const quizCard = el(
      'section',
      { class: 'sztb-card' },
      el('div', { class: 'sztb-card-head' }, el('span', { class: 'sztb-card-title', text: '当前测验' }), runBadge),
      hint('回填后请在「答题审核」核对答案，提交前需要你手动确认。'),
      el('div', { class: 'sztb-toolbar' }, runBtn, restoreBtn, stopBtn, reviewBtn),
      progressWrap,
      status,
    );

    const soundCard = el('section', { class: 'sztb-card' });
    soundCard.appendChild(renderSiteSettings(SITE_ID, null, ctx, { onlyGroups: [GROUP.AI] }));

    root.append(quizCard, configSection, soundCard);
    mountRunnerSettings(root);

    const offViews = subscribeAiProfileViews(() => {
      if (!disposed) refreshProfiles();
    });

    const sync = (): void => {
      const running = isQuizRunning();
      runBtn.disabled = running;
      restoreBtn.disabled = running;
      stopBtn.disabled = !running;
      const quiz = monitorState().quiz;
      if (quiz === null) {
        progressWrap.hidden = true;
        runBadge.textContent = running ? '准备中' : '待命';
        runBadge.dataset['tone'] = running ? 'accent' : 'neutral';
        status.textContent = running ? '正在等待试卷加载并读取题目…' : '请在测验页面启动 AI 作答。';
      } else {
        const pct = quiz.total <= 0 ? 0 : Math.round((quiz.done / quiz.total) * 100);
        progressWrap.hidden = false;
        progressFill.style.width = `${pct}%`;
        runBadge.textContent = QUIZ_PHASE_TEXT[quiz.phase];
        runBadge.dataset['tone'] = running ? 'ok' : quiz.phase === 'error' ? 'error' : 'accent';
        status.textContent = `已处理 ${quiz.done}/${quiz.total} 题（${pct}%）${quiz.message ? ` · ${quiz.message}` : ''}`;
      }
    };
    refreshProfiles();
    sync();
    const offRun = subscribeQuizRun(sync);
    const offProgress = subscribeMonitor(sync);
    window.addEventListener('hashchange', refreshProfiles);
    return () => {
      disposed = true;
      offViews();
      offRun();
      offProgress();
      window.removeEventListener('hashchange', refreshProfiles);
    };
  },
};
