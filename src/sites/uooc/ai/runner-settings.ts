import { read, write } from '../../../common/core/storage.ts';
import { el } from '../../../common/utils/dom.ts';
import { attachStepper } from '../../../common/ui/widgets/stepper.ts';
import { clearAnswerCache } from './answer-cache.ts';

export interface RunnerSettings {
  readonly budget: number;
  readonly explain: boolean;
  readonly reviewModel: string;
  readonly cache: boolean;
}

const KEY = 'uooc:ai:runner-settings';
const DEFAULTS: RunnerSettings = { budget: 0, explain: false, reviewModel: '', cache: false };

export function readRunnerSettings(): RunnerSettings {
  const raw = read<Partial<RunnerSettings>>(KEY, DEFAULTS) ?? DEFAULTS;
  return {
    budget: Number.isSafeInteger(raw.budget) && raw.budget! >= 0 && raw.budget! <= 10000 ? raw.budget! : 0,
    explain: raw.explain === true,
    reviewModel: typeof raw.reviewModel === 'string' ? raw.reviewModel.trim().slice(0, 200) : '',
    cache: raw.cache === true,
  };
}

export function mountRunnerSettings(root: HTMLElement): void {
  const settings = readRunnerSettings();
  const budget = el('input', { class: 'sztb-input', attrs: { type: 'number', min: 0, max: 10000, step: 1 } });
  budget.value = String(settings.budget);
  const model = el('input', { class: 'sztb-input', attrs: { type: 'text', maxlength: 200, placeholder: '可留空' } });
  model.value = settings.reviewModel;
  const explain = el('input', { class: 'sztb-switch', attrs: { type: 'checkbox', role: 'switch', id: 'sztb-runner-explain' } });
  explain.checked = settings.explain;
  const cache = el('input', { class: 'sztb-switch', attrs: { type: 'checkbox', role: 'switch', id: 'sztb-runner-cache' } });
  cache.checked = settings.cache;
  const status = el('div', { class: 'sztb-field-desc', attrs: { role: 'status' } });

  function save(): void {
    const limit = budget.valueAsNumber;
    if (!Number.isSafeInteger(limit) || limit < 0 || limit > 10000) {
      status.dataset['kind'] = 'error';
      status.textContent = '请输入 0 到 10000 的整数。';
      return;
    }
    try {
      write(KEY, { budget: limit, explain: explain.checked, reviewModel: model.value.trim(), cache: cache.checked });
      if (!cache.checked) clearAnswerCache();
      status.dataset['kind'] = 'ok';
      status.textContent = '已保存，下次启动作答时生效。';
    } catch {
      status.dataset['kind'] = 'error';
      status.textContent = '保存失败，请检查脚本存储权限。';
    }
  }

  const switchRow = (input: HTMLInputElement, title: string, desc: string) =>
    el(
      'div',
      { class: 'sztb-row sztb-row-switch' },
      el(
        'div',
        { class: 'sztb-row-main' },
        el('label', { class: 'sztb-row-label', text: title, attrs: { for: input.id } }),
        el('span', { class: 'sztb-row-desc', text: desc }),
      ),
      input,
    );

  root.appendChild(
    el(
      'details',
      { class: 'sztb-card-details' },
      el('summary', {}, el('span', { text: '作答策略' }), el('span', { class: 'sztb-summary-meta', text: '预算 / 复核 / 缓存' })),
      el(
        'div',
        { class: 'sztb-card-details-body' },
        el('div', { class: 'sztb-field' }, el('label', { class: 'sztb-field-label', text: '每次任务最大请求数（0 为不限）' }), attachStepper(budget)),
        el('div', { class: 'sztb-field' }, el('label', { class: 'sztb-field-label', text: '复核模型 ID（同一接口，仅分歧题使用）' }), model),
        switchRow(explain, '生成简短解题说明', '开启后会随答案附带简要思路，略微增加 token 消耗。'),
        switchRow(cache, '缓存一致的答案', '仅当前页面有效，最多保留 30 分钟。'),
        el(
          'div',
          { class: 'sztb-toolbar' },
          el('button', { class: 'sztb-btn', text: '保存策略', attrs: { type: 'button', 'data-variant': 'primary', 'data-size': 'sm' }, on: { click: save } }),
          el('button', {
            class: 'sztb-btn',
            text: '清空缓存',
            attrs: { type: 'button', 'data-size': 'sm' },
            on: {
              click: () => {
                clearAnswerCache();
                status.dataset['kind'] = 'ok';
                status.textContent = '已清空当前页面的答案缓存。';
              },
            },
          }),
        ),
        status,
      ),
    ),
  );
}
