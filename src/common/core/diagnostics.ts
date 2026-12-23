/**
 * 站点登录态与运行环境诊断注册表。
 *
 * 严格遵循依赖方向：`common/` 不 import `sites/`。
 * 各站点在装配时调用 `registerSiteDiagnostic(siteId, provider)` 注册真实探测器，
 * `main.ts` 注入 `StatusSnapshot`，供「日志 → 诊断与状态」子视图统一展示。
 */

interface DiagnosticField {
  readonly label: string;
  readonly value: string;
  readonly secret?: boolean;
  readonly tone?: 'ok' | 'warn' | 'error' | 'neutral';
}

export interface SiteDiagnostic {
  readonly loggedIn: boolean | 'unknown';
  readonly badge?: string;
  readonly source?: string;
  readonly fields?: readonly DiagnosticField[];
  readonly error?: string;
}

export interface StatusSnapshot {
  readonly resolution: string;
  readonly adapterId: string | null;
  readonly adapterName: string | null;
  readonly inject: boolean;
  readonly autoExpand: boolean;
  readonly tabCount: number;
  readonly registeredAdapters: readonly string[];
  readonly buildTime: string | null;
  readonly version: string;
  readonly buildNo: number | null;
}

type DiagnosticProvider = () => SiteDiagnostic | Promise<SiteDiagnostic>;

const siteProviders = new Map<string, DiagnosticProvider>();
let statusProvider: (() => StatusSnapshot) | null = null;

export function registerSiteDiagnostic(siteId: string, provider: DiagnosticProvider): void {
  siteProviders.set(siteId, provider);
}

export function getSiteDiagnostic(siteId: string): DiagnosticProvider | undefined {
  return siteProviders.get(siteId);
}

export function setStatusSnapshotProvider(fn: () => StatusSnapshot): void {
  statusProvider = fn;
}

export function getStatusSnapshot(): StatusSnapshot | null {
  return statusProvider === null ? null : statusProvider();
}

/** 敏感值打码：保留首尾，中间用 • 填充。 */
export function maskSecretValue(value: string): string {
  const chars = [...value];
  if (chars.length <= 2) return '•'.repeat(chars.length);
  if (chars.length <= 6) return `${chars[0]}${'•'.repeat(chars.length - 2)}${chars[chars.length - 1]}`;
  return `${chars.slice(0, 2).join('')}${'•'.repeat(4)}${chars.slice(-2).join('')}`;
}
