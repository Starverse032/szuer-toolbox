/**
 * 模型配置失效提醒：展开面板 → 切到 AI 作答 → 定位到「模型配置」下拉框 → 震动 → 通知刷新。
 * 用最小的假 PanelApi 把顺序钉住，不碰 DOM。
 */
import { assertDeepEqual, describe, it } from '../harness.ts';
import {
  currentExamId, AI_MODEL_CONFIG_ANCHOR, INVALID_MODEL_CONFIG_MESSAGE,
  revealInvalidModelConfig, subscribeAiProfileViews, syncAiProfileViews,
} from '../../src/sites/uooc/ai/model-config.ts';
import { parseLocalModelSpec } from '../../src/sites/uooc/ai/local-controls.ts';
import type { PanelApi } from '../../src/sites/types.ts';

describe('uooc/ai · 模型配置失效提醒', () => {
  it('提醒语指向【全局设置】检查接口地址和模型 ID', () => {
    if (!INVALID_MODEL_CONFIG_MESSAGE.includes('全局设置') || !INVALID_MODEL_CONFIG_MESSAGE.includes('模型 ID')) {
      throw new Error('失效提醒应指向【全局设置】并点名「模型 ID」');
    }
  });

  it('折叠时先展开，再切到 AI 作答并定位到模型配置、震动、通知视图刷新', () => {
    const calls: string[] = [];
    let collapsed = true;
    const host = {
      isCollapsed: () => collapsed,
      expand: () => {
        collapsed = false;
        calls.push('expand');
      },
      activateTab: (tabId: string, anchor?: string) => calls.push(`tab:${tabId}:${anchor ?? ''}`),
      shake: () => calls.push('shake'),
    } as unknown as PanelApi;
    const off = subscribeAiProfileViews(() => calls.push('sync'));
    try {
      revealInvalidModelConfig(host);
    } finally {
      off();
    }
    assertDeepEqual(calls, [
      'expand',
      `tab:uooc:ai:#${AI_MODEL_CONFIG_ANCHOR}`,
      'shake',
      'sync',
    ]);
  });

  it('已在 AI 作答页且展开时，不再重复 expand，但仍震动并定位', () => {
    const calls: string[] = [];
    const host = {
      isCollapsed: () => false,
      expand: () => calls.push('expand'),
      activateTab: (tabId: string, anchor?: string) => calls.push(`tab:${tabId}:${anchor ?? ''}`),
      shake: () => calls.push('shake'),
    } as unknown as PanelApi;
    revealInvalidModelConfig(host);
    assertDeepEqual(calls, [`tab:uooc:ai:#${AI_MODEL_CONFIG_ANCHOR}`, 'shake']);
  });

  it('syncAiProfileViews 通知已订阅的全部视图，退订后不再通知', () => {
    let a = 0;
    let b = 0;
    const offA = subscribeAiProfileViews(() => { a += 1; });
    const offB = subscribeAiProfileViews(() => { b += 1; });
    syncAiProfileViews();
    offA();
    syncAiProfileViews();
    offB();
    syncAiProfileViews();
    if (a !== 1 || b !== 2) throw new Error(`订阅次数不对：a=${String(a)} b=${String(b)}`);
  });
});

describe('当前试卷链接识别', () => {
  it('仅解析同源且编号匹配的试卷，不将其他链接作为查询目标', () => {
    const page = { origin: 'https://www.uooc.net.cn', pathname: '/home/exam/123' };
    const url = page.origin + page.pathname;
    assertDeepEqual(currentExamId(url, page), '123');
    assertDeepEqual(currentExamId(url + '/?x=1#info', page), '123');
    for (const link of ['', '123', url + '4', url + '/more', 'https://example.org/home/exam/123']) {
      assertDeepEqual(currentExamId(link, page), null);
    }
    assertDeepEqual(currentExamId(url, { ...page, pathname: '/home/learn/new/123' }), null);
  });

  it('兼容 /exam/<tid> 与 /exam/paper?tid=<tid>，拒绝不匹配的编号或跨源链接', () => {
    const origin = 'https://www.uooc.net.cn';
    assertDeepEqual(currentExamId(origin + '/exam/456', { origin, pathname: '/exam/456' }), '456');
    assertDeepEqual(currentExamId(origin + '/exam/paper?cid=1&tid=789', {
      origin, pathname: '/exam/paper', search: '?tid=789',
    }), '789');
    assertDeepEqual(currentExamId(origin + '/exam/paper?cid=1&tid=999', {
      origin, pathname: '/exam/paper', search: '?tid=789',
    }), null);
    assertDeepEqual(currentExamId('https://other.example/exam/456', { origin, pathname: '/exam/456' }), null);
  });
});

describe('本地模型标识解析', () => {
  it('规范化合法服务商，并将非本地模型名归一回默认 codex', () => {
    assertDeepEqual(parseLocalModelSpec('codex:gpt-5:high'), { provider: 'codex', slug: 'gpt-5', effort: 'high' });
    assertDeepEqual(parseLocalModelSpec('antigravity:gemini:low'), { provider: 'antigravity', slug: 'gemini', effort: 'low' });
    assertDeepEqual(parseLocalModelSpec('deepseek-flash'), { provider: 'codex', slug: '', effort: '' });
  });
});
