/**
 * 课程资料（课程文字资料 + DeepSeek 参考文件绑定 / 删除 / 独立试卷页课程识别）面板。
 * 从 model-config.ts 拆分出来，并对存储读取做内存缓存，避免父级表单每次按键都反序列化大文本。
 */

import { el } from '../../../common/utils/dom.ts';
import type { PanelApi } from '../../types.ts';
import {
  DEEPSEEK_FLASH, DEEPSEEK_MAX_LOCAL_INPUT, deepSeekFileExpired, isDeepSeekEndpoint, type DeepSeekReferenceFile,
} from './deepseek.ts';
import { deleteDeepSeekFile } from './deepseek-tools.ts';
import { fetchExamCourse } from './paper.ts';
import {
  courseReferenceFile, courseReferenceText, courseReferenceTextExpiry, referenceCourseFromUrl,
  referenceCourseId, removeReferenceFileBindings, setCourseReferenceFile, setCourseReferenceText,
} from '../settings.ts';

function button(text: string, click: (event: MouseEvent) => void): HTMLButtonElement {
  return el('button', {
    class: 'sztb-btn',
    text,
    attrs: { type: 'button' },
    on: { click },
  });
}

function hint(text = '', live = false): HTMLDivElement {
  return el('div', { class: 'sztb-field-desc', text, attrs: live ? { role: 'status' } : {} });
}

type ExamLocationLike = Pick<Location, 'origin' | 'pathname'> & { readonly search?: string };

function examTidFromPathAndSearch(pathname: string, search = ''): string | null {
  const fromPath = /^(?:\/home)?\/exam\/(\d+)\/?$/.exec(pathname)?.[1];
  if (fromPath) return fromPath;
  if (/^\/exam\/paper\/?$/.test(pathname)) {
    const tid = new URLSearchParams(search).get('tid');
    return tid && /^\d+$/.test(tid) ? tid : null;
  }
  return null;
}

/** 当前位置是否为独立试卷页（兼容 `/home/exam/<tid>`、`/exam/<tid>`、`/exam/paper?tid=<tid>`）。 */
function isStandaloneExamLocation(page: Pick<Location, 'pathname'> & { readonly search?: string }): boolean {
  return examTidFromPathAndSearch(page.pathname, page.search) !== null;
}

/** 试卷链接只用于匹配当前页，不能直接作为课程 ID 或请求地址。 */
export function currentExamId(value: string, page: ExamLocationLike): string | null {
  const tid = examTidFromPathAndSearch(page.pathname, page.search);
  if (!tid) return null;
  try {
    const url = new URL(value.trim());
    if (url.origin !== page.origin || url.username || url.password) return null;
    const targetTid = examTidFromPathAndSearch(url.pathname, url.search);
    return targetTid === tid ? tid : null;
  } catch {
    return null;
  }
}

export interface CourseReferenceUpdate {
  readonly baseUrl: string;
  readonly flash: boolean;
  readonly contextValue: string;
  readonly openAdvanced: () => void;
}

export interface CourseReferenceOptions {
  readonly host: PanelApi;
  readonly getBaseUrl: () => string;
  readonly isFlash: () => boolean;
  readonly getContextValue: () => string;
  readonly getDraftKey: (baseUrl: string) => string;
  readonly openAdvanced: () => void;
  readonly onUploadRequest: () => void;
  readonly onCourseChange: () => void;
}

export function mountCourseReferencePanel(opts: CourseReferenceOptions) {
  let disposed = false;
  let lookup: AbortController | undefined;
  let resolved: { id: string; name: string } | null = null;
  let linkPage = location.href;
  let deletingFile = false;

  const courseLink = el('input', {
    class: 'sztb-input',
    attrs: { id: 'sztb-ai-course-link', type: 'url', placeholder: '粘贴当前试卷或课程学习页链接', autocomplete: 'off' },
  });
  const identify = button('识别当前课程', () => {
    courseLink.value = location.origin + location.pathname + location.search;
    onCourseInput();
  });
  const courseLinkField = el('div', { class: 'sztb-field' },
    el('label', { class: 'sztb-field-label', text: '目标课程', attrs: { for: courseLink.id } }),
    courseLink,
    identify,
  );
  const courseTarget = hint('', true);

  function targetCourseId(): string | null {
    return isStandaloneExamLocation(location) && location.href === linkPage
      ? resolved?.id ?? referenceCourseFromUrl(courseLink.value)
      : referenceCourseId();
  }

  let courseId = targetCourseId();
  let cachedFile = courseReferenceFile(courseId);
  let cachedTextExpiry = courseReferenceTextExpiry(courseId);
  let lastState: CourseReferenceUpdate = {
    baseUrl: opts.getBaseUrl(),
    flash: opts.isFlash(),
    contextValue: opts.getContextValue(),
    openAdvanced: opts.openAdvanced,
  };

  function refreshCache(): void {
    cachedFile = courseReferenceFile(courseId);
    cachedTextExpiry = courseReferenceTextExpiry(courseId);
  }

  const courseText = el('textarea', {
    class: 'sztb-input',
    attrs: { id: 'sztb-ai-course-text', rows: 4, maxlength: DEEPSEEK_MAX_LOCAL_INPUT },
  });
  courseText.value = courseReferenceText(courseId);
  const courseTextStatus = hint('', true);
  const courseTextExpiry = hint();

  const fileHint = hint();
  const fileStatus = hint('', true);

  function render(): void {
    const examPage = isStandaloneExamLocation(location);
    courseTextField.hidden = courseId === null;
    courseTextExpiry.textContent = cachedTextExpiry === undefined
      ? ''
      : `到期日期：${new Date(cachedTextExpiry).toLocaleDateString()}`;
    courseLinkField.hidden = !examPage;
    courseTarget.style.display = examPage ? '' : 'none';
    identify.disabled = lookup !== undefined || deletingFile;
    courseTarget.textContent = lookup ? '正在向优课查询所属课程…'
      : courseId !== null ? `目标课程：${resolved?.name || ''}（ID ${courseId}）。绑定将替换该课原有文件引用。`
      : currentExamId(courseLink.value, location) ? '优课未返回匹配的课程，请重试或粘贴课程学习页链接。'
      : courseLink.value.trim() ? '请使用当前试卷或课程学习页的完整网址。'
      : '可直接识别当前课程，无需填写链接。也可以粘贴课程学习页网址。';
    fileActions.style.display = courseId === null ? 'none' : '';
    uploadFile.disabled = deletingFile || !lastState.flash || courseId === null;
    removeFile.hidden = cachedFile === undefined;
    deleteFile.hidden = cachedFile === undefined;
    removeFile.disabled = deleteFile.disabled = deletingFile;
    fileHint.textContent = courseId === null
      ? examPage ? '' : '请在对应课程的学习页管理文件。'
      : !lastState.flash && cachedFile === undefined ? '上传文件需要 DeepSeek Flash，当前模型不支持。'
      : cachedFile === undefined ? '当前课程尚未绑定文件。可上传 PDF、Word 或 PPT。'
      : deepSeekFileExpired(cachedFile) ? `${cachedFile.name} 已过期，请重新上传或移除。`
      : `${cachedFile.name} · 已绑定当前课程${lastState.flash ? '' : '，切换至 DeepSeek Flash 后启用'}` +
        (cachedFile.expiresAt === undefined ? '' : ` · ${new Date(cachedFile.expiresAt).toLocaleDateString()} 到期`);
  }

  const courseTextField = el('div', { class: 'sztb-field' },
    el('label', { class: 'sztb-field-label', text: '课程文字资料', attrs: { for: courseText.id } }),
    courseText,
    el('div', { class: 'sztb-toolbar' },
      button('保存课程资料', () => {
        if (courseId === null || courseId !== targetCourseId() || !isDeepSeekEndpoint(opts.getBaseUrl())) return;
        try {
          setCourseReferenceText(courseId, courseText.value);
          cachedTextExpiry = courseReferenceTextExpiry(courseId);
          render();
          courseTextStatus.textContent = courseText.value.trim() ? '课程文字资料已保存' : '课程文字资料已清除';
        } catch {
          courseTextStatus.textContent = '无法保存课程文字资料，请检查脚本存储设置';
        }
      }),
      button('复制方案资料到本课程', () => {
        const schemeText = opts.getContextValue().trim();
        if (!schemeText) {
          courseTextStatus.textContent = '当前方案没有文字资料可以复制';
          return;
        }
        const combined = [...new Set([courseText.value.trim(), schemeText].filter(Boolean))].join('\n\n');
        if (combined.length > courseText.maxLength) {
          courseTextStatus.textContent = '复制后会超过资料长度上限，请先缩短文字';
          return;
        }
        courseText.value = combined;
        courseTextStatus.textContent = '请点击「保存课程资料」';
      }),
    ),
    hint('当前课程的测验和独立作业共用，保存后有效期 180 天。清空后保存即可移除。'),
    courseTextExpiry,
    courseTextStatus,
  );

  const removeFile = button('解除课程绑定', () => {
    if (courseId === null || courseId !== targetCourseId()) return;
    try {
      setCourseReferenceFile(courseId);
      cachedFile = courseReferenceFile(courseId);
      render();
      fileStatus.textContent = '已解除当前课程绑定，文件仍留在 DeepSeek。';
    } catch {
      fileStatus.textContent = '无法解除课程绑定，请检查脚本存储设置。';
    }
  });

  const deleteFile = button('删除云端文件', () => {
    if (deletingFile || courseId === null || courseId !== targetCourseId()) return;
    const targetCourse = courseId;
    const file = courseReferenceFile(targetCourse);
    const currentBaseUrl = opts.getBaseUrl();
    if (file === undefined || !isDeepSeekEndpoint(currentBaseUrl)) return;
    const key = opts.getDraftKey(currentBaseUrl.trim());
    if (!key) {
      fileStatus.textContent = '请先填写当前 DeepSeek 账号的 API Key。';
      return;
    }
    deletingFile = true;
    render();
    void (async () => {
      try {
        const confirmed = await opts.host.confirm({
          title: '删除 DeepSeek 云端文件？',
          body: `将永久删除「${file.name}」并解除使用该文件的课程绑定。`,
          confirmText: '永久删除',
          danger: true,
        });
        if (!confirmed || disposed || targetCourse !== targetCourseId() ||
          courseReferenceFile(targetCourse)?.id !== file.id ||
          !isDeepSeekEndpoint(opts.getBaseUrl()) || key !== opts.getDraftKey(opts.getBaseUrl().trim())) return;
        fileStatus.textContent = '正在删除云端文件…';
        await deleteDeepSeekFile(file.id, key);
        try {
          removeReferenceFileBindings(file.id);
        } catch {
          throw new Error('云端文件已删除，本机绑定清理失败，请手动解除课程绑定');
        }
        if (!disposed && courseId === targetCourse) {
          cachedFile = undefined;
          fileStatus.textContent = '云端文件已删除，相关课程绑定已解除。';
        }
      } catch (err) {
        if (!disposed && courseId === targetCourse) {
          fileStatus.textContent = err instanceof Error ? err.message : '无法确认云端文件是否删除。';
        }
      } finally {
        deletingFile = false;
        if (!disposed) {
          refreshCache();
          render();
        }
      }
    })();
  });

  const uploadFile = button('上传作答参考文件', () => {
    if (courseId !== null && courseId === targetCourseId()) opts.onUploadRequest();
  });
  const fileActions = el('div', { class: 'sztb-toolbar' }, uploadFile, removeFile, deleteFile);

  function resetLookup(): void {
    lookup?.abort();
    lookup = undefined;
    resolved = null;
  }

  function updateCourse(): void {
    if (linkPage !== location.href) {
      resetLookup();
      courseLink.value = '';
      linkPage = location.href;
    }
    const next = targetCourseId();
    if (next === courseId) {
      render();
      return;
    }
    courseId = next;
    courseText.value = courseReferenceText(next);
    refreshCache();
    courseTextStatus.textContent = '';
    fileStatus.textContent = '';
    opts.onCourseChange();
    render();
  }

  function onCourseInput(): void {
    resetLookup();
    linkPage = location.href;
    const tid = currentExamId(courseLink.value, location);
    if (!tid) {
      updateCourse();
      return;
    }
    const controller = new AbortController();
    lookup = controller;
    updateCourse();
    void fetchExamCourse(tid, controller.signal).then((course) => {
      if (lookup === controller && linkPage === location.href) resolved = course;
    }).catch((error) => {
      if (!controller.signal.aborted) fileStatus.textContent = String(error);
    }).finally(() => {
      if (lookup !== controller) return;
      lookup = undefined;
      updateCourse();
    });
  }

  courseLink.addEventListener('input', onCourseInput);
  window.addEventListener('hashchange', updateCourse);
  window.addEventListener('popstate', updateCourse);

  return {
    courseLinkField,
    courseTarget,
    fileHint,
    fileActions,
    fileStatus,
    courseTextField,
    currentCourseId: () => courseId,
    clearFileStatus: () => { fileStatus.textContent = ''; },
    update(state: CourseReferenceUpdate): void {
      lastState = state;
      render();
    },
    attachFile(file: DeepSeekReferenceFile): string | null {
      if (deletingFile) return '请等待云端文件删除完成';
      if (courseId === null || courseId !== targetCourseId()) return '请先确认目标课程，再上传并绑定文件';
      if (!isDeepSeekEndpoint(opts.getBaseUrl()) || !opts.isFlash()) {
        return `请将模型设为 ${DEEPSEEK_FLASH} 后绑定文件`;
      }
      try {
        setCourseReferenceFile(courseId, file);
        cachedFile = courseReferenceFile(courseId);
        opts.openAdvanced();
        render();
        return null;
      } catch {
        return '无法保存课程文件，请检查脚本存储设置';
      }
    },
    dispose(): void {
      disposed = true;
      resetLookup();
      window.removeEventListener('hashchange', updateCourse);
      window.removeEventListener('popstate', updateCourse);
    },
  };
}
