/**
 * 「模型配置」编辑器：一个／多个大模型方案的增删改查与连接测试。
 *
 * 2026-12-20 用户要求：这一块**整体从【AI 作答】迁到【全局设置】标签页**；
 * 【AI 作答】页只保留下拉框选「用哪个方案」（见 tabs/ai.ts）。
 * 本模块通过 `syncAiProfileViews()` / `subscribeAiProfileViews()` 与下拉框保持同步；
 * `aiProfileEditorDirty()` 让【AI 作答】页在编辑器还有未保存修改时拦下「开始作答」。
 */

import { el } from '../../../common/utils/dom.ts';
import { copyText } from '../../../common/utils/clipboard.ts';
import { backendName } from '../../../common/core/storage.ts';
import { attachStepper, syncStepper } from '../../../common/ui/widgets/stepper.ts';
import type { PanelApi, TabContext } from '../../types.ts';
import { LOCAL_BRIDGE, isLocalBridgeEndpoint, testConnection, validateLlmEndpoint } from './llm.ts';
import {
  DEEPSEEK_FLASH, DEEPSEEK_MAX_LOCAL_INPUT, DEEPSEEK_MAX_OUTPUT, DEEPSEEK_ORIGIN, DEEPSEEK_PRO,
  deepSeekModel, deepSeekOptions, isDeepSeekEndpoint, THINKING_MODES,
} from './deepseek.ts';
import { localControls, parseLocalModelSpec } from './local-controls.ts';
import { mountCourseReferencePanel } from './course-reference-panel.ts';
import { mountDeepSeekTools } from './deepseek-tools-panel.ts';
import { cleanExpiredReferences } from './reference-cleanup.ts';
import {
  activeAiProfile, aiConfig, aiProfiles, aiProfileSecret, exportAiProfiles,
  removeAiProfile, saveAiProfile, selectAiProfile, trackReferenceFile,
} from '../settings.ts';
import type { AiProfile } from '../settings.ts';

export { currentExamId } from './course-reference-panel.ts';

/** 【AI 作答】页里「模型配置」下拉框所在区块的 id（`activateTab` 锚点用它定位） */
export const AI_MODEL_CONFIG_ANCHOR = 'sztb-ai-model-config';
/** 模型配置不可用时的提醒文案（AI 作答页 / 运行入口共用） */
export const INVALID_MODEL_CONFIG_MESSAGE = '当前模型配置已失效：请到【全局设置】检查接口地址和模型 ID。';

type ProfileViewListener = () => void;
const profileViewListeners = new Set<ProfileViewListener>();

/** 订阅「模型方案可能变了」：专业的选择器下拉、全局设置里的编辑器都靠它刷新 */
export function subscribeAiProfileViews(listener: ProfileViewListener): () => void {
  profileViewListeners.add(listener);
  return () => { profileViewListeners.delete(listener); };
}

/** 通知所有模型配置视图刷新（选了方案 / 保存 / 删除之后调用） */
export function syncAiProfileViews(): void {
  for (const listener of [...profileViewListeners]) listener();
}

/**
 * 模型配置失效时的统一提醒：展开面板、切到【AI 作答】并滚动/高亮到「模型配置」下拉框，
 * 同时震动一下悬浮窗。`ui` 只负责定位与震动，具体文案由 AI 作答页自己渲染。
 */
export function revealInvalidModelConfig(host: PanelApi): void {
  if (host.isCollapsed()) host.expand();
  host.activateTab('uooc:ai', `#${AI_MODEL_CONFIG_ANCHOR}`);
  host.shake();
  syncAiProfileViews();
}

let editorDirty = false;
/** 【AI 作答】页的「开始作答」靠它判断全局设置里是否还有没保存的模型配置修改 */
export function aiProfileEditorDirty(): boolean {
  return editorDirty;
}

function button(text: string, click: (event: MouseEvent) => void, primary = false): HTMLButtonElement {
  return el('button', {
    class: 'sztb-btn',
    text,
    attrs: { type: 'button', ...(primary ? { 'data-variant': 'primary' } : {}) },
    on: { click },
  });
}

function input(id: string, type = 'text', attrs: Record<string, string> = {}): HTMLInputElement {
  return el('input', { class: 'sztb-input', attrs: { id: `sztb-ai-${id}`, type, ...attrs } });
}

function checkboxRow(control: HTMLInputElement, label: string): HTMLLabelElement {
  return el('label', { class: 'sztb-row' }, control,
    el('span', { class: 'sztb-row-label', text: label }));
}

function field(label: string, control: HTMLElement, ...description: HTMLElement[]): HTMLElement {
  const focusable = control.matches('input, select, textarea')
    ? control
    : control.querySelector<HTMLElement>('input, select, textarea');
  const forId = focusable?.id ?? '';
  return el('div', { class: 'sztb-field' },
    el('label', { class: 'sztb-field-label', text: label, attrs: forId === '' ? {} : { for: forId } }),
    control,
    ...description,
  );
}

function hint(text = '', live = false): HTMLDivElement {
  return el('div', { class: 'sztb-field-desc', text, attrs: live ? { role: 'status' } : {} });
}

export function mountModelConfig(root: HTMLElement, ctx: TabContext): () => void {
  let profile = activeAiProfile();
  let savedKey = aiProfileSecret(profile.id, profile.baseUrl);
  let creating = false;
  let dirty = false;
  editorDirty = false;
  const setDirty = (next: boolean): void => {
    dirty = next;
    editorDirty = next;
  };
  let removeKey = false;
  let test: AbortController | undefined;
  let hideKeyTimer: number | undefined;
  let disposed = false;

  const profileSelect = el('select', { class: 'sztb-select', attrs: { id: 'sztb-ai-profile' } });
  const name = input('name', 'text', { maxlength: '40' });
  const baseUrl = input('endpoint', 'url', { placeholder: 'https://api.example.com/v1', 'aria-describedby': 'sztb-ai-endpoint-hint' });
  const model = input('model', 'text', { placeholder: '服务商提供的模型 ID' });
  const apiKey = input('key', 'password', { autocomplete: 'new-password', spellcheck: 'false', 'aria-describedby': 'sztb-ai-key-hint' });
  const timeout = input('timeout', 'number', { min: '1', max: '2147483', step: 'any' });
  const timeoutStepper = attachStepper(timeout);
  const concurrency = input('concurrency', 'number', { min: '1', max: '8', step: '1' });
  const concurrencyStepper = attachStepper(concurrency);
  const format = el('select', { class: 'sztb-select', attrs: { id: 'sztb-ai-format' } },
    el('option', { text: '兼容文本', attrs: { value: 'text' } }),
    el('option', { text: 'JSON（服务支持时）', attrs: { value: 'json' } }),
  );
  const vision = el('input', { attrs: { type: 'checkbox', id: 'sztb-ai-vision' } });
  const thinking = el('select', { class: 'sztb-select', attrs: { id: 'sztb-ai-thinking' } },
    ...THINKING_MODES.map((value, index) => el('option', {
      text: ['跟随模型', '关闭', '低', '高', '最高'][index], attrs: { value },
    })));
  const search = el('input', { attrs: { type: 'checkbox' } });
  const readUrl = el('input', { attrs: { type: 'checkbox' } });
  const maxTokens = input('max-tokens', 'number', { min: '1', max: String(DEEPSEEK_MAX_OUTPUT), step: '1', placeholder: '跟随模型' });
  const inputLimit = input('input-limit', 'number', { min: '1', max: String(DEEPSEEK_MAX_LOCAL_INPUT), step: '1', placeholder: '留空由接口判断' });
  const maxTokensStepper = attachStepper(maxTokens);
  const inputLimitStepper = attachStepper(inputLimit);
  const context = el('textarea', {
    class: 'sztb-input', attrs: { id: 'sztb-ai-context', placeholder: '粘贴正文，文件名或路径不会导入文档', rows: 4, maxlength: DEEPSEEK_MAX_LOCAL_INPUT },
  });
  const modelHint = hint();
  const contextHint = hint('', true);
  const endpointHint = hint();
  endpointHint.id = 'sztb-ai-endpoint-hint';
  const keyHint = hint();
  keyHint.id = 'sztb-ai-key-hint';
  const status = hint('', true);
  const diagnostics = hint('', true);
  const keyPreview = el('code', { class: 'sztb-field-desc', attrs: { hidden: true } });
  keyPreview.style.overflowWrap = 'anywhere';
  const tools = mountDeepSeekTools(
    () => {
      const draft = readDraft();
      return draft === null || !isDeepSeekEndpoint(draft.baseUrl) ? null : {
        ...draft, apiKey: draftKey(draft), profileId: draft.id,
      };
    },
    (reference) => {
      const next = [context.value.trim(), reference.trim()].filter(Boolean).join('\n\n');
      if (next.length > context.maxLength) return false;
      context.value = next;
      advanced.open = true;
      markDirty();
      return true;
    },
    (file) => courseRef.attachFile(file),
    trackReferenceFile,
  );
  const courseRef = mountCourseReferencePanel({
    host: ctx.host,
    getBaseUrl: () => baseUrl.value,
    isFlash: () => deepSeekModel(model.value.trim()) === DEEPSEEK_FLASH,
    getContextValue: () => context.value,
    getDraftKey: (draftBaseUrl) => draftKey({ ...profile, baseUrl: draftBaseUrl }),
    openAdvanced: () => { advanced.open = true; },
    onUploadRequest: () => tools.openUpload(),
    onCourseChange: () => {
      tools.reset();
      updatePreview();
    },
  });
  const advanced = el('details', { class: 'sztb-field' },
    el('summary', { text: 'DeepSeek 思考与上下文' }),
    field('思考强度', thinking),
    checkboxRow(search, '联网搜索'),
    checkboxRow(readUrl, '阅读参考资料里的公开链接'),
    modelHint,
    field('最大输出 Token', maxTokensStepper),
    field('文本输入上限（字符）', inputLimitStepper),
    el('div', { class: 'sztb-field-label', text: '作答参考文件' }),
    courseRef.courseLinkField,
    courseRef.courseTarget,
    courseRef.fileHint,
    courseRef.fileActions,
    courseRef.fileStatus,
    courseRef.courseTextField,
    el('label', { class: 'sztb-field-label', text: '作答参考资料（纯文本）', attrs: { for: context.id } }),
    context,
    contextHint,
  );

  function concealKey(): void {
    if (hideKeyTimer !== undefined) window.clearTimeout(hideKeyTimer);
    hideKeyTimer = undefined;
    apiKey.type = 'password';
    keyPreview.textContent = '';
    keyPreview.hidden = true;
    showBtn.textContent = '显示密钥';
    showBtn.setAttribute('aria-pressed', 'false');
  }

  function selectedKey(): string {
    return savedKey;
  }

  const modelField = field('模型 ID', model);
  const localUi = localControls(
    model,
    () => apiKey.value.trim() || (removeKey ? '' : selectedKey()),
    markDirty,
    () => updatePreview(),
  );

  function updatePreview(): void {
    const endpoint = validateLlmEndpoint(baseUrl.value);
    endpointHint.textContent = endpoint.issue ?? `请求地址 ${endpoint.url}`;
    endpointHint.style.overflowWrap = 'anywhere';
    baseUrl.setAttribute('aria-invalid', String(baseUrl.value.trim() !== '' && endpoint.url === undefined));
    const saved = selectedKey();
    apiKey.placeholder = saved && !removeKey ? '已保存，填写可替换' : '按服务商要求填写';
    keyHint.textContent = backendName() === 'GM' ? '密钥保存在脚本管理器的独立存储中。' : '当前环境只在本次页面会话中保存密钥。';
    showBtn.disabled = !apiKey.value && (!saved || removeKey);
    clearBtn.disabled = !apiKey.value && (!saved || removeKey);
    saveBtn.disabled = !dirty;
    resetBtn.disabled = !dirty;
    const official = isDeepSeekEndpoint(baseUrl.value);
    const raw = model.value.trim();
    const selected = deepSeekModel(raw);
    const flash = selected === DEEPSEEK_FLASH;
    advanced.hidden = !official;
    tools.node.hidden = !official;
    search.disabled = readUrl.disabled = official && !flash;
    thinking.disabled = official && !flash && selected !== DEEPSEEK_PRO;
    const local = endpoint.url === LOCAL_BRIDGE + '/chat/completions';
    modelField.hidden = local;
    if (local) {
      if (concurrency.value !== '1') {
        concurrency.value = '1';
      }
      concurrency.disabled = true;
      syncStepper(concurrency);
    } else if (concurrency.disabled) {
      concurrency.disabled = false;
      syncStepper(concurrency);
    }
    const canSee = localUi.sync(local);
    vision.disabled = (official && selected === DEEPSEEK_PRO) || (local && !canSee);
    if (local) {
      const { provider: localProvider } = parseLocalModelSpec(raw);
      keyHint.textContent = '填写本地安装器或启动器显示的配对令牌，无需提供平台 API Key。';
      endpointHint.textContent = localProvider === 'codex'
        ? 'Codex CLI · 并发固定为 1；可勾选题图，最多 4 张，每张 512 KiB。内容将发送给所选云端模型。'
        : 'Antigravity CLI · 并发固定为 1；仅支持文字。内容将发送给所选云端模型。';
    }
    courseRef.update({
      baseUrl: baseUrl.value,
      flash,
      contextValue: context.value,
      openAdvanced: () => { advanced.open = true; },
    });
    const courseId = courseRef.currentCourseId();
    contextHint.textContent = /^[^\r\n]+\.(?:pdf|docx?|pptx?)$/i.test(context.value.trim())
      ? '这里只输入了文字，未读取文档内容。请使用上方的文件上传功能。'
      : '这里的文字随模型方案跨课程使用。' + (courseId === null ? '' : '仅供本课使用的内容请填入「课程文字资料」。');
    modelHint.textContent = !flash ? '联网搜索和阅读链接适用于 deepseek-flash。'
      : raw !== selected ? `此旧模型 ID 会按 deepseek-flash 请求。`
      : search.checked || readUrl.checked ? '联网工具开启时，兼容文本协议会替代接口 JSON 模式。' : '';
  }

  function cancelTest(): void {
    test?.abort();
    test = undefined;
    testBtn.disabled = false;
    diagnostics.textContent = '';
  }

  function load(next: AiProfile): void {
    courseRef.clearFileStatus();
    cancelTest();
    tools.reset();
    concealKey();
    profile = next;
    savedKey = creating ? '' : aiProfileSecret(next.id, next.baseUrl);
    setDirty(creating);
    removeKey = false;
    profileSelect.replaceChildren(...aiProfiles().map((item) => el('option', {
      text: item.name, attrs: { value: item.id },
    })));
    if (creating) profileSelect.add(el('option', { text: '新方案（未保存）', attrs: { value: next.id } }));
    profileSelect.value = next.id;
    name.value = next.name;
    baseUrl.value = next.baseUrl;
    model.value = next.model;
    apiKey.value = '';
    timeout.value = String(next.timeoutMs / 1000);
    concurrency.value = isLocalBridgeEndpoint(next.baseUrl) ? '1' : String(next.concurrency);
    format.value = next.responseFormat;
    vision.checked = next.vision;
    thinking.value = next.deepSeek?.thinking ?? 'auto';
    search.checked = next.deepSeek?.search ?? false;
    readUrl.checked = next.deepSeek?.readUrl ?? false;
    maxTokens.value = next.deepSeek?.maxTokens?.toString() ?? '';
    inputLimit.value = next.deepSeek?.inputLimit?.toString() ?? '';
    syncStepper(timeout);
    syncStepper(concurrency);
    syncStepper(maxTokens);
    syncStepper(inputLimit);
    context.value = next.deepSeek?.context ?? '';
    deleteBtn.disabled = creating || aiProfiles().length <= 1;
    status.textContent = creating ? '填写方案名称、接口地址与模型 ID 后保存。' : '';
    updatePreview();
  }

  function markDirty(event?: Event): void {
    cancelTest();
    if (event?.target === baseUrl && apiKey.value.trim().startsWith('szu-local-')) apiKey.value = '';
    if (event?.target === baseUrl || event?.target === apiKey) tools.reset();
    if (event?.target !== apiKey || apiKey.type !== 'text') concealKey();
    setDirty(true);
    status.textContent = '有未保存的修改。';
    updatePreview();
  }

  function readDraft(): AiProfile | null {
    const endpoint = validateLlmEndpoint(baseUrl.value);
    if (endpoint.url === undefined) {
      status.textContent = endpoint.issue;
      baseUrl.focus();
      return null;
    }
    if (apiKey.value.trim().startsWith('szu-local-') && endpoint.url !== LOCAL_BRIDGE + '/chat/completions') {
      status.textContent = '本地配对令牌只能用于本机桥接地址。';
      return null;
    }
    if (name.value.trim() === '' || model.value.trim() === '') {
      status.textContent = '请填写方案名称和模型 ID。';
      (name.value.trim() === '' ? name : model).focus();
      return null;
    }
    const timeoutMs = Math.round(timeout.valueAsNumber * 1000);
    if (!Number.isFinite(timeoutMs) || timeoutMs < 1000 || timeoutMs > 2147483647) {
      status.textContent = '请填写有效的超时秒数（至少 1 秒）。';
      timeout.focus();
      return null;
    }
    const concurrencyCount = concurrency.valueAsNumber;
    if (!Number.isInteger(concurrencyCount) || concurrencyCount < 1 || concurrencyCount > 8) {
      status.textContent = '并发请求请填写 1 到 8 的整数。';
      concurrency.focus();
      return null;
    }
    const official = isDeepSeekEndpoint(baseUrl.value);
    if (official && (!maxTokens.checkValidity() || !inputLimit.checkValidity())) {
      status.textContent = '请按输入框范围填写正整数，或留空使用默认值。';
      (!maxTokens.checkValidity() ? maxTokens : inputLimit).focus();
      return null;
    }
    const deepSeek = official ? deepSeekOptions({
      thinking: thinking.value, search: search.checked, readUrl: readUrl.checked,
      maxTokens: maxTokens.valueAsNumber, inputLimit: inputLimit.valueAsNumber, context: context.value,
    }) : undefined;
    return {
      id: profile.id,
      name: name.value.trim(),
      baseUrl: baseUrl.value.trim(),
      model: model.value.trim(),
      timeoutMs,
      concurrency: concurrencyCount,
      responseFormat: format.value === 'json' ? 'json' : 'text',
      vision: vision.checked && !vision.disabled,
      ...(deepSeek === undefined ? {} : { deepSeek }),
    };
  }

  function draftKey(draft: AiProfile): string {
    if (apiKey.value.trim() !== '') return apiKey.value.trim();
    const prior = validateLlmEndpoint(profile.baseUrl).url;
    const next = validateLlmEndpoint(draft.baseUrl).url;
    const sameOrigin = prior !== undefined && next !== undefined && new URL(prior).origin === new URL(next).origin;
    return !removeKey && sameOrigin ? selectedKey() : '';
  }

  const newBtn = button('新建方案', () => {
    if (dirty) {
      status.textContent = '请先保存或取消当前修改。';
      return;
    }
    creating = true;
    load({
      id: `profile-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`,
      name: '', baseUrl: '', model: '', timeoutMs: 60000, concurrency: 1, responseFormat: 'text', vision: false,
    });
    name.focus();
  });
  const deleteBtn = button('删除方案', () => {
    if (dirty) {
      status.textContent = '请先保存或取消当前修改。';
      return;
    }
    const removed = profile;
    void ctx.host.confirm({
      title: '删除模型方案',
      body: `删除「${removed.name}」及其保存的密钥？`,
      confirmText: '删除方案',
      danger: true,
    }).then((confirmed) => {
      if (!confirmed || disposed || profile.id !== removed.id || dirty) return;
      try {
        removeAiProfile(removed.id);
        load(activeAiProfile());
        syncAiProfileViews();
        status.textContent = '方案已删除。';
        if (aiConfig() === null) revealInvalidModelConfig(ctx.host);
      } catch {
        status.textContent = '无法删除方案，请检查脚本管理器的存储设置。';
      }
    });
  });
  const exportBtn = button('复制方案 JSON', (event) => {
    if (!event.isTrusted) return;
    void (async () => {
      try {
        const result = await copyText(exportAiProfiles());
        if (disposed) return;
        status.textContent = result.ok
          ? '已复制保存的模型方案。导出省略密钥、接口查询参数与片段。'
          : '无法复制方案，请检查剪贴板权限。';
      } catch {
        if (!disposed) status.textContent = '无法读取或复制方案。';
      }
    })();
  });
  const showBtn = button('显示密钥', (event) => {
    if (!event.isTrusted) return;
    if (apiKey.type === 'text' || !keyPreview.hidden) {
      concealKey();
      return;
    }
    if (apiKey.value !== '') apiKey.type = 'text';
    else {
      keyPreview.textContent = selectedKey();
      keyPreview.hidden = false;
    }
    showBtn.textContent = '隐藏密钥';
    showBtn.setAttribute('aria-pressed', 'true');
    hideKeyTimer = window.setTimeout(concealKey, 8000);
  });
  showBtn.setAttribute('aria-pressed', 'false');
  const clearBtn = button('清除密钥', () => {
    apiKey.value = '';
    removeKey = true;
    markDirty();
    status.textContent = '保存后清除本方案的密钥。';
  });
  const saveBtn = button('保存方案', () => {
    const draft = readDraft();
    if (draft === null) return;
    try {
      const key = apiKey.value.trim() || (removeKey ? '' : undefined);
      saveAiProfile(draft, key);
      void cleanExpiredReferences();
      creating = false;
      load(activeAiProfile());
      syncAiProfileViews();
      status.textContent = '方案已保存，下次作答会使用此配置。';
    } catch {
      status.textContent = '保存失败，请检查脚本管理器的存储设置。';
    }
  }, true);
  const resetBtn = button('取消修改', () => {
    creating = false;
    load(activeAiProfile());
  });
  const deepSeekPreset = button('填入 DeepSeek 官方配置', () => {
    if (!isDeepSeekEndpoint(baseUrl.value)) apiKey.value = '';
    if (!name.value.trim() || name.value === '默认方案') name.value = 'DeepSeek Flash';
    baseUrl.value = DEEPSEEK_ORIGIN;
    model.value = DEEPSEEK_FLASH;
    markDirty();
    advanced.open = true;
    tools.reset();
    status.textContent = '已填入官方接口和 Flash 模型。填写 API Key 后保存。';
  });
  function localPreset(id: 'codex' | 'antigravity', label: string): HTMLButtonElement {
    return button(label, () => {
      if (!creating) {
        if (dirty) {
          status.textContent = '请先保存或取消当前修改。';
          return;
        }
        newBtn.click();
      }
      if (baseUrl.value !== LOCAL_BRIDGE) apiKey.value = '';
      name.value = label;
      baseUrl.value = LOCAL_BRIDGE;
      model.value = id;
      format.value = 'text';
      vision.checked = false;
      timeout.value = '180';
      concurrency.value = '1';
      syncStepper(timeout);
      syncStepper(concurrency);
      tools.reset();
      markDirty();
      status.textContent = '启用本地桥接后，在 API Key 栏填入配对令牌，读取模型并保存方案。';
    });
  }
  const testBtn = button('测试连接', () => {
    const draft = readDraft();
    if (draft === null) return;
    cancelTest();
    const controller = new AbortController();
    test = controller;
    testBtn.disabled = true;
    diagnostics.textContent = '正在发送自带样题测试接口…';
    const started = performance.now();
    void testConnection({ ...draft, apiKey: draftKey(draft) }, controller.signal).then((result) => {
      if (test !== controller || disposed) return;
      test = undefined;
      testBtn.disabled = false;
      diagnostics.textContent = result.detail + ' · ' + draft.model + ' · ' +
        ((performance.now() - started) / 1000).toFixed(1) + ' 秒';
    });
  });

  profileSelect.addEventListener('change', () => {
    if (dirty) {
      profileSelect.value = profile.id;
      status.textContent = '请先保存或取消当前修改。';
      return;
    }
    try {
      selectAiProfile(profileSelect.value);
      load(activeAiProfile());
      syncAiProfileViews();
      status.textContent = `已切换到「${profile.name}」。`;
      if (aiConfig() === null) revealInvalidModelConfig(ctx.host);
    } catch {
      profileSelect.value = profile.id;
      status.textContent = '无法切换方案，请检查脚本管理器的存储设置。';
    }
  });
  for (const control of [name, baseUrl, model, apiKey, timeout, concurrency, maxTokens, inputLimit, context]) {
    control.addEventListener('input', markDirty);
  }
  for (const control of [format, vision, thinking, search, readUrl]) control.addEventListener('change', markDirty);

  // 单独隔离密钥控件，避免宿主页面通过外层面板的开放 Shadow DOM 读到密码值。
  const secretHost = el('div');
  secretHost.attachShadow({ mode: 'closed' }).append(
    el('style', { text: `
      .sztb-field { display: grid; gap: 3px; margin-bottom: 10px; padding: 0 8px; }
      .sztb-field-label { font-size: calc(13px * var(--sztb-font-scale, 1)); }
      .sztb-field-desc { color: var(--sztb-text-dim); font-size: calc(12px * var(--sztb-font-scale, 1)); line-height: 1.45; }
      .sztb-toolbar { display: flex; gap: 6px; flex-wrap: wrap; }
      .sztb-input, .sztb-btn {
        box-sizing: border-box; font: inherit; color: var(--sztb-text); background: var(--sztb-bg);
        border: 1px solid var(--sztb-border); border-radius: 6px; padding: 5px 8px;
      }
      .sztb-input { width: 100%; min-width: 0; }
      .sztb-btn { cursor: pointer; }
      .sztb-btn:disabled { opacity: .5; cursor: default; }
    ` }),
    field('API Key', apiKey, keyHint, keyPreview, el('div', { class: 'sztb-toolbar' }, showBtn, clearBtn)),
  );
  root.append(el('section', { class: 'sztb-field', attrs: { id: 'sztb-global-model-config' } },
    el('div', { class: 'sztb-group-title', text: '模型配置' }),
    field('当前方案', profileSelect, el('div', { class: 'sztb-toolbar' }, newBtn, deleteBtn, exportBtn)),
    field('方案名称', name),
    field('接口地址', baseUrl, endpointHint, deepSeekPreset,
      el('div', { class: 'sztb-toolbar' }, localPreset('codex', '本地 Codex'), localPreset('antigravity', '本地 Antigravity'))),
    modelField,
    localUi.node,
    secretHost,
    el('div', { class: 'sztb-field-row' },
      field('单次超时（秒）', timeoutStepper),
      field('并发请求', concurrencyStepper),
    ),
    field('输出格式', format),
    checkboxRow(vision, '允许将题目图片发送给支持图片输入的模型'),
    advanced,
    el('div', { class: 'sztb-toolbar' }, saveBtn, resetBtn, testBtn),
    status,
    diagnostics,
    tools.node,
  ));
  load(profile);
  const stopProfileViews = subscribeAiProfileViews(() => {
    if (disposed || dirty) return;
    const active = activeAiProfile();
    if (active.id === profile.id) return;
    creating = false;
    load(active);
  });

  return () => {
    disposed = true;
    localUi.dispose();
    courseRef.dispose();
    editorDirty = false;
    stopProfileViews();
    tools.reset();
    cancelTest();
    concealKey();
    apiKey.value = '';
  };
}
