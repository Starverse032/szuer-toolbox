/**
 * 关键事件系统桌面通知与后台标题闪烁提醒。
 *
 * 默认关闭；开启后仅在用户切到后台（或显式 `onlyWhenHidden: false`）时触发，
 * 避免前台操作时打扰。无 Notification 权限或浏览器不支持时，退化为短时标题闪烁。
 */

import { read, write } from './storage.ts';

const NOTIFY_KEY = 'ui:notify:enabled';
const MAX_BLINKS = 6;
const BLINK_INTERVAL_MS = 900;

let blinkTimer: number | null = null;
let originalTitle: string | null = null;
let listeningVisibility = false;

export function isSystemNotifyEnabled(): boolean {
  return read<boolean>(NOTIFY_KEY, false) === true;
}

export function setSystemNotifyEnabled(enabled: boolean): void {
  write(NOTIFY_KEY, enabled);
}

export async function requestNotifyPermission(): Promise<'granted' | 'denied' | 'unsupported'> {
  if (typeof Notification === 'undefined' || typeof Notification.requestPermission !== 'function') {
    return 'unsupported';
  }
  if (Notification.permission === 'granted') return 'granted';
  if (Notification.permission === 'denied') return 'denied';
  try {
    const result = await Notification.requestPermission();
    return result === 'granted' ? 'granted' : 'denied';
  } catch {
    return 'denied';
  }
}

function stopTitleBlink(): void {
  if (blinkTimer !== null && typeof window !== 'undefined') {
    window.clearInterval(blinkTimer);
    blinkTimer = null;
  }
  if (originalTitle !== null && typeof document !== 'undefined') {
    document.title = originalTitle;
    originalTitle = null;
  }
}

function ensureVisibilityListener(): void {
  if (listeningVisibility || typeof document === 'undefined') return;
  listeningVisibility = true;
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) stopTitleBlink();
  });
}

function startTitleBlink(label: string): void {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;
  stopTitleBlink();
  ensureVisibilityListener();
  originalTitle = document.title;
  const flashTitle = `【${label}】${originalTitle}`;
  let count = 0;
  let showFlash = true;
  document.title = flashTitle;
  blinkTimer = window.setInterval(() => {
    count += 1;
    if (!document.hidden || count >= MAX_BLINKS) {
      stopTitleBlink();
      return;
    }
    showFlash = !showFlash;
    document.title = showFlash ? flashTitle : (originalTitle ?? '');
  }, BLINK_INTERVAL_MS);
}

export interface SystemNoticeOptions {
  /** 默认 true：仅在标签页处于后台时提醒 */
  readonly onlyWhenHidden?: boolean;
  /** 通知 tag，同类通知覆盖而不堆叠 */
  readonly tag?: string;
}

export function sendSystemNotice(title: string, body: string, opts: SystemNoticeOptions = {}): void {
  if (!isSystemNotifyEnabled()) return;
  if (typeof document === 'undefined') return;
  const onlyWhenHidden = opts.onlyWhenHidden !== false;
  if (onlyWhenHidden && !document.hidden) return;

  if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
    try {
      const note = new Notification(title, {
        body,
        ...(opts.tag !== undefined ? { tag: opts.tag } : {}),
      });
      note.onclick = () => {
        try {
          window.focus();
          note.close();
        } catch {
          /* 忽略无法聚焦的受限环境 */
        }
      };
      return;
    } catch {
      /* Notification 构造受限时退化为标题闪烁 */
    }
  }

  if (document.hidden) {
    startTitleBlink(title);
  }
}
