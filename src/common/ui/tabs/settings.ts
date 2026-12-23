/**
 * 公共标签页「全局设置」。
 *
 * 包含：
 *   1. 外观与交互偏好（主题 / 强调色 / 透明度 / 字号 / 间距 / 动画 / 后台通知）
 *   2. 命中站点对应的附加区块（按 `siteId` 隔离，避免在本科选课页出现 UOOC 模型配置）
 *   3. 无独立设置页站点的功能开关与参数
 *   4. 数据备份与恢复（脱敏导出/导入 JSON + 重置面板位置与尺寸）
 */

import { clear, el } from '../../utils/dom.ts';
import { copyText } from '../../utils/clipboard.ts';
import { scoped } from '../../core/log.ts';
import { applyBackup, exportBackupJson, parseBackupJson } from '../../core/backup.ts';
import { renderDisplayPreferences } from '../display.ts';
import { registeredSiteIds } from '../../core/settings.ts';
import {
  renderSiteSettings,
  siteHasSettings,
  emptyHint,
} from '../widgets/settings-form.ts';
import type { TabContext, TabRegistration } from '../../../sites/types.ts';

const log = scoped('ui/settings');

/** 站点名映射由 main 装配时注入（settings 模块不反向依赖 registry） */
let siteNameOf: (siteId: string) => string = (id) => id;

/** 「该站点有没有自己的设置标签页」同样由 main 注入 */
let ownsSettingsTabOf: (siteId: string) => boolean = () => false;

/** 当前页面命中的站点 id（未命中为 null），由 main 装配时注入 */
let currentSiteIdOf: () => string | null = () => null;

/** 重置面板几何位置的回调，由 main 装配时注入 */
let resetPanelLayoutHandler: (() => void) | null = null;

export function setSiteNameResolver(fn: (siteId: string) => string): void {
  siteNameOf = fn;
}

export function setOwnSettingsTabResolver(fn: (siteId: string) => boolean): void {
  ownsSettingsTabOf = fn;
}

export function setCurrentSiteIdResolver(fn: () => string | null): void {
  currentSiteIdOf = fn;
}

export function setPanelResetHandler(fn: () => void): void {
  resetPanelLayoutHandler = fn;
}

/** 由站点注册进「全局设置」的额外区块（例如 UOOC 的模型配置编辑器） */
export interface GlobalSettingsSection {
  readonly id: string;
  /** 若指定了站点 id，则在命中其他具体站点时跳过渲染，防止跨站串台 */
  readonly siteId?: string;
  mount(root: HTMLElement, ctx: TabContext): void | (() => void);
}

const extraSections = new Map<string, GlobalSettingsSection>();

/** 注册一个附加区块；同 id 重复注册会覆盖（便于热重载/测试重复装配） */
export function registerGlobalSettingsSection(section: GlobalSettingsSection): void {
  extraSections.set(section.id, section);
}

function downloadJsonFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function renderBackupCard(ctx: TabContext): HTMLElement {
  const status = el('div', { class: 'sztb-field-desc', attrs: { role: 'status' } });
  const pasteArea = el('textarea', {
    class: 'sztb-input',
    attrs: {
      rows: 4,
      placeholder: '粘贴导出的备份 JSON 内容，或点击上方「选择文件导入」…',
      'aria-label': '导入备份 JSON',
    },
  });
  const fileInput = el('input', {
    attrs: { type: 'file', accept: '.json,application/json', hidden: true },
  });

  const runImport = (raw: string): void => {
    const parsed = parseBackupJson(raw);
    if (!parsed.ok) {
      status.dataset['kind'] = 'error';
      status.textContent = parsed.error;
      return;
    }
    const d = parsed.data;
    const summaryLines = [
      `外观偏好：${Object.keys(d.display).length} 项`,
      `安全/留痕开关：${Object.keys(d.toggles).length} 项（不可逆开关将强制跳过）`,
      `参数设置：${Object.keys(d.values).length} 项`,
      `自定义课程：${d.customCourses.length} 门`,
      `AI 模型方案：${d.aiProfiles.length} 个（不覆盖本机已保存密钥）`,
      `选课队列：${d.bkxkTasks ? '含' : '不含'} · 监控列表：${d.bkxkMonitor ? '含' : '不含'}`,
    ];
    void ctx.host.confirm({
      title: '确认恢复备份配置？',
      body: `将写入以下数据：\n\n${summaryLines.join('\n')}\n\n恢复后部分页面可能需要重新打开标签页或刷新页面生效。`,
      confirmText: '确认导入',
      cancelText: '取消',
    }).then((confirmed) => {
      if (!confirmed) return;
      try {
        const res = applyBackup(d);
        status.dataset['kind'] = 'ok';
        const skipNote = res.skippedIrreversible > 0
          ? `；已跳过 ${res.skippedIrreversible} 个不可逆开关（请手动开启）`
          : '';
        status.textContent =
          `已导入：外观 ${res.displayCount} 项、开关 ${res.toggleCount} 项、参数 ${res.valueCount} 项、` +
          `自定义课程 ${res.customCourseCount} 门、模型方案 ${res.aiProfileCount} 个${skipNote}。`;
        pasteArea.value = '';
        ctx.host.toast('备份配置已恢复', 'success');
      } catch (err) {
        status.dataset['kind'] = 'error';
        status.textContent = `导入失败：${err instanceof Error ? err.message : String(err)}`;
      }
    });
  };

  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    void file.text().then((text) => {
      pasteArea.value = text;
      runImport(text);
    }).catch(() => {
      status.dataset['kind'] = 'error';
      status.textContent = '读取备份文件失败';
    }).finally(() => {
      fileInput.value = '';
    });
  });

  const exportFileBtn = el('button', {
    class: 'sztb-btn',
    text: '下载备份 JSON',
    attrs: { type: 'button', 'data-variant': 'soft' },
    on: {
      click: () => {
        try {
          const json = exportBackupJson();
          const day = new Date().toISOString().slice(0, 10);
          downloadJsonFile(`szuer-toolbox-backup-${day}.json`, json);
          status.dataset['kind'] = 'ok';
          status.textContent = '已下载脱敏备份（不含密钥、配对令牌与课程参考资料）。';
        } catch (err) {
          status.dataset['kind'] = 'error';
          status.textContent = `导出失败：${err instanceof Error ? err.message : String(err)}`;
        }
      },
    },
  });

  const copyBtn = el('button', {
    class: 'sztb-btn',
    text: '复制备份 JSON',
    attrs: { type: 'button' },
    on: {
      click: () => {
        void copyText(exportBackupJson()).then((res) => {
          status.dataset['kind'] = res.ok ? 'ok' : 'error';
          status.textContent = res.ok
            ? '已复制脱敏备份到剪贴板（不含密钥与课程资料）。'
            : `复制失败：${res.detail}`;
        });
      },
    },
  });

  const pickFileBtn = el('button', {
    class: 'sztb-btn',
    text: '选择文件导入',
    attrs: { type: 'button' },
    on: { click: () => fileInput.click() },
  });

  const importBtn = el('button', {
    class: 'sztb-btn',
    text: '从文本框恢复',
    attrs: { type: 'button', 'data-variant': 'primary' },
    on: { click: () => runImport(pasteArea.value) },
  });

  const resetLayoutBtn = el('button', {
    class: 'sztb-btn',
    text: '重置面板位置与大小',
    attrs: { type: 'button' },
    on: {
      click: () => {
        if (resetPanelLayoutHandler === null) {
          ctx.host.toast('当前环境无法重置布局', 'warn');
          return;
        }
        resetPanelLayoutHandler();
        ctx.host.toast('已恢复默认面板位置与大小', 'success');
      },
    },
  });

  return el(
    'details',
    { class: 'sztb-card-details' },
    el('summary', {}, el('span', { text: '数据备份与布局' }), el('span', { class: 'sztb-summary-meta', text: '脱敏导出 / 恢复' })),
    el(
      'div',
      { class: 'sztb-card-details-body' },
      el('div', {
        class: 'sztb-field-desc',
        text: '导出包含外观偏好、参数、自定义课程、选课/监控队列与 AI 方案结构；自动排除密钥、配对令牌、课程资料和不可逆开关。',
      }),
      el('div', { class: 'sztb-toolbar' }, exportFileBtn, copyBtn, pickFileBtn, resetLayoutBtn),
      fileInput,
      pasteArea,
      el('div', { class: 'sztb-toolbar' }, importBtn),
      status,
    ),
  );
}

function renderTab(root: HTMLElement, ctx: TabContext): () => void {
  clear(root);
  root.appendChild(renderDisplayPreferences(root));

  const currentSite = currentSiteIdOf();
  const disposers: Array<() => void> = [];
  for (const section of extraSections.values()) {
    if (section.siteId !== undefined && currentSite !== null && currentSite !== section.siteId) {
      continue;
    }
    try {
      const dispose = section.mount(root, ctx);
      if (typeof dispose === 'function') disposers.push(dispose);
    } catch (err) {
      log.error(`全局设置附加区块 ${section.id} 挂载失败`, err);
    }
  }

  const sites = registeredSiteIds().filter((id) => siteHasSettings(id));
  let renderedSiteSettings = false;
  for (const siteId of sites) {
    if (ownsSettingsTabOf(siteId)) continue;
    const card = el('section', { class: 'sztb-card' });
    card.appendChild(renderSiteSettings(siteId, siteNameOf(siteId), ctx));
    root.appendChild(card);
    renderedSiteSettings = true;
  }
  if (sites.length === 0 && !renderedSiteSettings && extraSections.size === 0) {
    root.appendChild(emptyHint('当前没有已注册的功能开关'));
  }

  root.appendChild(renderBackupCard(ctx));

  return () => {
    for (const dispose of disposers) {
      try {
        dispose();
      } catch (err) {
        log.warn('全局设置附加区块卸载时抛错', err);
      }
    }
  };
}

export const settingsTab: TabRegistration = {
  id: 'common:settings',
  title: '全局设置',
  order: 10,
  mount(root, ctx) {
    return renderTab(root, ctx);
  },
};
