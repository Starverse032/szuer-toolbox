/**
 * 全量配置脱敏备份与恢复。
 *
 * 红线约束：
 *   1. 绝不导出 API Key / 配对令牌 / 课程参考资料（`uooc:ai-secret:*`、`value:uooc:ai-api-key`、`uooc:reference-*`）；
 *   2. 导出 `toggles` 时跳过所有已注册为 `irreversible` 的高危开关；
 *   3. 导入时对 JSON 做原型污染防护与逐项类型校验，且再次强制跳过 `irreversible` 开关，
 *      同时保留用户本机已保存的密钥不被覆盖。
 */

import { allToggles, setValue, valuesOf } from './settings.ts';
import { listKeys, read, write } from './storage.ts';
import { parseCustomCourses, readCustomCourses, writeCustomCourses } from '../custom/courses.ts';
import type { CustomCourse } from '../custom/courses.ts';

export const BACKUP_SCHEMA_VERSION = 1;

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SECRET_KEY_PATTERN = /(?:api[-_]?key|secret|token|password|credential)/i;

const AI_PROFILES_KEY = 'uooc:ai-profiles';
const AI_ACTIVE_PROFILE_KEY = 'uooc:ai-active-profile';
const AI_RUNNER_SETTINGS_KEY = 'uooc:ai:runner-settings';
const BKXK_TASKS_KEY = 'bkxk:tasks';
const BKXK_MONITOR_KEY = 'bkxk:monitor';
const DISPLAY_PREFIX = 'ui:display:';
const NOTIFY_KEY = 'ui:notify:enabled';

export interface BackupPayload {
  readonly version: number;
  readonly exportedAt: string;
  readonly display: Record<string, string | boolean>;
  readonly toggles: Record<string, boolean>;
  readonly values: Record<string, string>;
  readonly customCourses: readonly CustomCourse[];
  readonly bkxkTasks: Record<string, unknown> | null;
  readonly bkxkMonitor: Record<string, unknown> | null;
  readonly aiProfiles: readonly Record<string, unknown>[];
  readonly aiActiveProfile: string | null;
  readonly aiRunnerSettings: Record<string, unknown> | null;
}

export interface BackupImportResult {
  readonly displayCount: number;
  readonly toggleCount: number;
  readonly skippedIrreversible: number;
  readonly valueCount: number;
  readonly customCourseCount: number;
  readonly aiProfileCount: number;
  readonly restoredTasks: boolean;
  readonly restoredMonitor: boolean;
  readonly restoredRunnerSettings: boolean;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isSafeKey(key: string): boolean {
  return key.length > 0 && key.length <= 160 && !FORBIDDEN_KEYS.has(key);
}

function isSecretSettingKey(key: string): boolean {
  return SECRET_KEY_PATTERN.test(key);
}

function irreversibleToggleKeySet(): Set<string> {
  const out = new Set<string>();
  for (const t of allToggles()) {
    if (t.risk === 'irreversible') out.add(`toggle:${t.siteId}:${t.id}`);
  }
  return out;
}

function stripUrlParams(raw: string): string {
  try {
    const url = new URL(raw);
    if (url.protocol === 'https:' || url.protocol === 'http:') {
      return `${url.origin}${url.pathname}`;
    }
  } catch {
    /* 无法解析的旧地址置空，避免意外泄露参数 */
  }
  return '';
}

function sanitizeAiProfile(candidate: unknown): Record<string, unknown> | null {
  if (!isPlainObject(candidate)) return null;
  const id = candidate['id'];
  const name = candidate['name'];
  const baseUrl = candidate['baseUrl'];
  const model = candidate['model'];
  const timeoutMs = candidate['timeoutMs'];
  const concurrency = candidate['concurrency'];
  if (
    typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id)
    || typeof name !== 'string'
    || typeof baseUrl !== 'string'
    || typeof model !== 'string'
    || typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs < 1000
    || typeof concurrency !== 'number' || !Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8
  ) {
    return null;
  }
  const clean: Record<string, unknown> = {
    id,
    name: name.slice(0, 60),
    baseUrl: baseUrl === '' ? '' : stripUrlParams(baseUrl),
    model: model.slice(0, 200),
    timeoutMs,
    concurrency,
    responseFormat: candidate['responseFormat'] === 'json' ? 'json' : 'text',
    vision: candidate['vision'] === true,
  };
  const ds = candidate['deepSeek'];
  if (isPlainObject(ds)) {
    const dsClean: Record<string, unknown> = {};
    if (typeof ds['thinking'] === 'string') dsClean['thinking'] = ds['thinking'];
    if (typeof ds['search'] === 'boolean') dsClean['search'] = ds['search'];
    if (typeof ds['readUrl'] === 'boolean') dsClean['readUrl'] = ds['readUrl'];
    if (typeof ds['maxTokens'] === 'number' && Number.isFinite(ds['maxTokens'])) dsClean['maxTokens'] = ds['maxTokens'];
    if (typeof ds['inputLimit'] === 'number' && Number.isFinite(ds['inputLimit'])) dsClean['inputLimit'] = ds['inputLimit'];
    // 严禁导出 context / referenceFile
    clean['deepSeek'] = dsClean;
  }
  return clean;
}

function sanitizeQueueStore(raw: unknown): Record<string, unknown> | null {
  if (!isPlainObject(raw) || !Array.isArray(raw['items'])) return null;
  return { ...raw, items: raw['items'] };
}

function sanitizeRunnerSettings(raw: unknown): Record<string, unknown> | null {
  if (!isPlainObject(raw)) return null;
  const budget = typeof raw['budget'] === 'number' && Number.isSafeInteger(raw['budget']) && raw['budget'] >= 0 && raw['budget'] <= 10000
    ? raw['budget'] : 0;
  return {
    budget,
    explain: raw['explain'] === true,
    reviewModel: typeof raw['reviewModel'] === 'string' ? raw['reviewModel'].trim().slice(0, 200) : '',
    cache: raw['cache'] === true,
  };
}

/** 构造脱敏备份对象。 */
function exportBackupObject(): BackupPayload {
  const keys = listKeys();
  const irreversible = irreversibleToggleKeySet();

  const display: Record<string, string | boolean> = {};
  const toggles: Record<string, boolean> = {};
  const values: Record<string, string> = {};

  for (const key of keys) {
    if (!isSafeKey(key)) continue;
    if (key.startsWith(DISPLAY_PREFIX)) {
      const v = read<unknown>(key, null);
      if (typeof v === 'string' || typeof v === 'boolean') display[key] = v;
    } else if (key === NOTIFY_KEY) {
      const v = read<unknown>(key, null);
      if (typeof v === 'boolean') display[key] = v;
    } else if (key.startsWith('toggle:')) {
      if (irreversible.has(key)) continue;
      const v = read<unknown>(key, null);
      if (typeof v === 'boolean') toggles[key] = v;
    } else if (key.startsWith('value:')) {
      if (isSecretSettingKey(key)) continue;
      const v = read<unknown>(key, null);
      if (typeof v === 'string') values[key] = v;
      else if (typeof v === 'number' && Number.isFinite(v)) values[key] = String(v);
    }
  }

  const rawProfiles = read<unknown>(AI_PROFILES_KEY, null);
  const aiProfiles: Record<string, unknown>[] = [];
  if (Array.isArray(rawProfiles)) {
    for (const item of rawProfiles) {
      const clean = sanitizeAiProfile(item);
      if (clean !== null) aiProfiles.push(clean);
    }
  }

  const active = read<unknown>(AI_ACTIVE_PROFILE_KEY, null);

  return {
    version: BACKUP_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    display,
    toggles,
    values,
    customCourses: readCustomCourses(),
    bkxkTasks: sanitizeQueueStore(read<unknown>(BKXK_TASKS_KEY, null)),
    bkxkMonitor: sanitizeQueueStore(read<unknown>(BKXK_MONITOR_KEY, null)),
    aiProfiles,
    aiActiveProfile: typeof active === 'string' && /^[\w-]{1,64}$/.test(active) ? active : null,
    aiRunnerSettings: sanitizeRunnerSettings(read<unknown>(AI_RUNNER_SETTINGS_KEY, null)),
  };
}

/** 导出脱敏备份 JSON 字符串。 */
export function exportBackupJson(): string {
  return JSON.stringify(exportBackupObject(), null, 2);
}

/** 扫描并拒绝包含原型污染键的对象（纯函数）。 */
function hasUnsafeKeys(value: unknown, depth = 0): boolean {
  if (depth > 8 || value === null || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some((item) => hasUnsafeKeys(item, depth + 1));
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return true;
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) return true;
    if (hasUnsafeKeys((value as Record<string, unknown>)[key], depth + 1)) return true;
  }
  return false;
}

/** 校验并解析备份 JSON（纯函数）。 */
export function parseBackupJson(raw: string): { ok: true; data: BackupPayload } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (trimmed === '') return { ok: false, error: '备份内容为空' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: 'JSON 格式无效，请检查是否完整粘贴' };
  }
  if (!isPlainObject(parsed)) return { ok: false, error: '备份根节点必须是 JSON 对象' };
  if (hasUnsafeKeys(parsed)) return { ok: false, error: '备份包含不安全的对象键，已拒绝导入' };

  const version = parsed['version'];
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1 || version > BACKUP_SCHEMA_VERSION) {
    return { ok: false, error: `不支持的备份版本：${String(version)}` };
  }

  const display: Record<string, string | boolean> = {};
  if (isPlainObject(parsed['display'])) {
    for (const [k, v] of Object.entries(parsed['display'])) {
      if (!isSafeKey(k) || (!k.startsWith(DISPLAY_PREFIX) && k !== NOTIFY_KEY)) continue;
      if (typeof v === 'string' || typeof v === 'boolean') display[k] = v;
    }
  }

  const toggles: Record<string, boolean> = {};
  if (isPlainObject(parsed['toggles'])) {
    for (const [k, v] of Object.entries(parsed['toggles'])) {
      if (!isSafeKey(k) || !k.startsWith('toggle:') || typeof v !== 'boolean') continue;
      toggles[k] = v;
    }
  }

  const values: Record<string, string> = {};
  if (isPlainObject(parsed['values'])) {
    for (const [k, v] of Object.entries(parsed['values'])) {
      if (!isSafeKey(k) || !k.startsWith('value:') || isSecretSettingKey(k)) continue;
      if (typeof v === 'string') values[k] = v;
    }
  }

  const customCourses = parseCustomCourses(parsed['customCourses']);
  const bkxkTasks = sanitizeQueueStore(parsed['bkxkTasks']);
  const bkxkMonitor = sanitizeQueueStore(parsed['bkxkMonitor']);

  const aiProfiles: Record<string, unknown>[] = [];
  if (Array.isArray(parsed['aiProfiles'])) {
    for (const item of parsed['aiProfiles']) {
      const clean = sanitizeAiProfile(item);
      if (clean !== null) aiProfiles.push(clean);
    }
  }

  const rawActive = parsed['aiActiveProfile'];
  const aiActiveProfile = typeof rawActive === 'string' && /^[\w-]{1,64}$/.test(rawActive) ? rawActive : null;
  const aiRunnerSettings = sanitizeRunnerSettings(parsed['aiRunnerSettings']);

  return {
    ok: true,
    data: {
      version,
      exportedAt: typeof parsed['exportedAt'] === 'string' ? parsed['exportedAt'] : '',
      display,
      toggles,
      values,
      customCourses,
      bkxkTasks,
      bkxkMonitor,
      aiProfiles,
      aiActiveProfile,
      aiRunnerSettings,
    },
  };
}

/** 将已校验的备份写入本地存储；不可逆开关一律跳过，不触碰本机密钥。 */
export function applyBackup(data: BackupPayload): BackupImportResult {
  const irreversible = irreversibleToggleKeySet();
  let displayCount = 0;
  let toggleCount = 0;
  let skippedIrreversible = 0;
  let valueCount = 0;

  for (const [k, v] of Object.entries(data.display)) {
    write(k, v);
    displayCount += 1;
  }

  for (const [k, v] of Object.entries(data.toggles)) {
    if (irreversible.has(k)) {
      skippedIrreversible += 1;
      continue;
    }
    write(k, v);
    toggleCount += 1;
  }

  for (const [k, v] of Object.entries(data.values)) {
    if (isSecretSettingKey(k)) continue;
    const match = /^value:([^:]+):(.+)$/.exec(k);
    if (match) {
      const siteId = match[1]!;
      const id = match[2]!;
      const registered = valuesOf(siteId).some((def) => def.id === id);
      if (registered) setValue(siteId, id, v);
      else write(k, v);
    } else {
      write(k, v);
    }
    valueCount += 1;
  }

  const customCourseCount = data.customCourses.length;
  if (customCourseCount > 0) {
    writeCustomCourses(data.customCourses);
  }

  const restoredTasks = data.bkxkTasks !== null;
  if (data.bkxkTasks !== null) write(BKXK_TASKS_KEY, data.bkxkTasks);

  const restoredMonitor = data.bkxkMonitor !== null;
  if (data.bkxkMonitor !== null) write(BKXK_MONITOR_KEY, data.bkxkMonitor);

  const aiProfileCount = data.aiProfiles.length;
  if (aiProfileCount > 0) {
    write(AI_PROFILES_KEY, data.aiProfiles);
    if (data.aiActiveProfile !== null && data.aiProfiles.some((p) => p['id'] === data.aiActiveProfile)) {
      write(AI_ACTIVE_PROFILE_KEY, data.aiActiveProfile);
    }
  }

  const restoredRunnerSettings = data.aiRunnerSettings !== null;
  if (data.aiRunnerSettings !== null) write(AI_RUNNER_SETTINGS_KEY, data.aiRunnerSettings);

  return {
    displayCount,
    toggleCount,
    skippedIrreversible,
    valueCount,
    customCourseCount,
    aiProfileCount,
    restoredTasks,
    restoredMonitor,
    restoredRunnerSettings,
  };
}
