/**
 * UOOC 试卷页面识别与就绪等待（从 ai/index.ts 拆分）。
 *
 * 兼容三种地址形态：
 *   - 旧版学习页内同源 iframe `/exam/<tid>`
 *   - 整页跳转 `/exam/paper?cid=<cid>&tid=<tid>`
 *   - 独立考试页 `/home/exam/<tid>`（开考前有 #commentDialog 考前说明层）
 */

import { waitTimeoutMs } from '../settings.ts';
import { quizDomReady } from './fill.ts';

/**
 * 从一个地址里取测验的 `tid`；取不到返回 null。
 * 相对地址（iframe 的 `src` 常写成 `/exam/1208164042`）以当前页为基准解析。
 */
export function tidFromLocation(href: string = location.href): string | null {
  let u: URL;
  try {
    u = new URL(href, location.href);
  } catch {
    return null;
  }
  const fromQuery = u.searchParams.get('tid');
  if (fromQuery !== null && fromQuery !== '') return fromQuery;
  const m = /^(?:\/home)?\/exam\/(\d{6,})\/?$/.exec(u.pathname);
  return m !== null && m[1] !== undefined ? m[1] : null;
}

/** 当前所在页面上「那份试卷」的 `tid`（先扫答题 iframe，再回退当前地址）。 */
export function quizTidOnPage(): string | null {
  for (const frame of document.querySelectorAll('iframe')) {
    const src = frame.getAttribute('src') ?? '';
    if (!src.includes('/exam/')) continue;
    const tid = tidFromLocation(src);
    if (tid !== null) return tid;
  }
  return tidFromLocation();
}

export function isStandaloneQuizPage(): boolean {
  return /^\/(?:home\/)?exam\//.test(location.pathname) && tidFromLocation() !== null;
}

/** 页面上的【考前说明】层是否还开着（#commentDialog 挂在 .layui-layer 内）。 */
export function preExamNoticeOpen(): boolean {
  const dialog = document.querySelector('#commentDialog');
  return dialog !== null && dialog.closest('.layui-layer') !== null;
}

/** 当前页面上那份试卷的 iframe；独立整页试卷返回 null。 */
export function quizFrameOnPage(tid: string): HTMLIFrameElement | null {
  for (const frame of document.querySelectorAll('iframe')) {
    const src = frame.getAttribute('src') ?? '';
    if (src.includes('/exam/') && tidFromLocation(src) === tid) return frame;
  }
  return null;
}

function waitTick(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function waitForQuizDocument(
  tid: string,
  frame: HTMLIFrameElement | null,
  checkPage: () => void,
  signal?: AbortSignal,
): Promise<Document> {
  const deadline = Date.now() + waitTimeoutMs();
  for (;;) {
    checkPage();
    const doc = frame === null ? document : frame.contentDocument;
    if (doc !== null && tidFromLocation(doc.URL) === tid && quizDomReady(doc)) return doc;
    if (Date.now() >= deadline) throw new Error('试卷还没加载完成，请打开试卷后重试');
    await waitTick(100, signal);
  }
}
