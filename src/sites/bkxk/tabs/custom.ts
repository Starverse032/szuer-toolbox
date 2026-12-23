/**
 * 本科选课【自定义】标签页（含 7×13 迷你周课表可视化预览与智能折叠录入表单）。
 */

import { el } from '../../../common/utils/dom.ts';
import {
  appendCourse,
  makeCourseId,
  readCustomCourses,
  removeCourse,
  setCourseEnabled,
  updateCourse,
  writeCustomCourses,
} from '../../../common/custom/courses.ts';
import type { CustomCourse, CustomCourseDraft } from '../../../common/custom/courses.ts';
import { scoped } from '../../../common/core/log.ts';
import { isEnabled } from '../../../common/core/settings.ts';
import type { TabContext, TabRegistration } from '../../types.ts';
import { countSelfConflicts } from '../custom.ts';
import { buildCustomWeekGrid, weekGridStats } from '../custom-grid.ts';
import {
  DRAFT_LIMITS,
  draftsFromText,
  emptySegment,
  placeFromDraft,
  validateDraft,
} from '../custom-form.ts';
import type { ParityChoice, SegmentDraft } from '../custom-form.ts';
import { SITE_ID, TOGGLE } from '../settings.ts';
import { refreshTimetable } from '../timetable.ts';
import { CN_WEEKDAY, parsePlace } from '../time.ts';
import { CUSTOM_TAB_CSS } from './custom-style.ts';

const log = scoped('bkxk/custom-tab');

const BKXK_CUSTOM_TAB_ID = 'bkxk:custom';
const SHORT_DAYS = ['一', '二', '三', '四', '五', '六', '日'];

const PARITY_OPTIONS: readonly (readonly [ParityChoice, string])[] = [
  ['', '每周'],
  ['单', '单周'],
  ['双', '双周'],
];

export const BKXK_CUSTOM_TAB: TabRegistration = {
  id: BKXK_CUSTOM_TAB_ID,
  title: '自定义',
  order: 150,
  css: CUSTOM_TAB_CSS,
  mount(root: HTMLElement, ctx: TabContext): void {
    mountCustomTab(root, ctx);
  },
};

function mountCustomTab(root: HTMLElement, ctx: TabContext): void {
  let courses: readonly CustomCourse[] = readCustomCourses();
  let editingId: string | null = null;
  let segs: SegmentDraft[] = [emptySegment()];

  const offNote = el('div', {
    class: 'sztb-note',
    text:
      '「自定义课程」已在【设置】里关闭：这些课不会参与列表页的冲突追加，' +
      '也不会注入课表。要使用请到【设置】页打开它，再切回本页。',
  });
  offNote.hidden = true;

  const body = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '9px' } });

  // ── 迷你周课表预览卡片 ──
  const gridMeta = el('span', { class: 'sztb-pill', text: '0 节' });
  const gridContainer = el('div', { class: 'sztb-bkxk-grid-wrap' });
  const previewCard = el(
    'section',
    { class: 'sztb-card' },
    el('div', { class: 'sztb-card-head' }, el('span', { class: 'sztb-card-title', text: '周课表预览' }), gridMeta),
    gridContainer,
  );

  // ── 智能折叠表单 ──
  const formSummaryTitle = el('span', { text: '添加自定义课程' });
  const formSummaryMeta = el('span', { class: 'sztb-summary-meta', text: '点击展开录入' });

  const nameInput = el('input', {
    class: 'sztb-input',
    attrs: { type: 'text', placeholder: '例：线性代数（重修）', maxlength: 40 },
  });
  const teacherInput = el('input', {
    class: 'sztb-input',
    attrs: { type: 'text', placeholder: '可空，例：张三', maxlength: 30 },
  });

  const segBox = el('div');
  const addSegBtn = el('button', { class: 'sztb-btn', attrs: { type: 'button', 'data-size': 'sm' }, text: '再加一段' });
  const submitBtn = el('button', {
    class: 'sztb-btn',
    attrs: { type: 'button', 'data-variant': 'primary', 'data-size': 'sm' },
    text: '添加',
  });
  const cancelBtn = el('button', { class: 'sztb-btn', attrs: { type: 'button', 'data-size': 'sm' }, text: '取消编辑' });
  cancelBtn.hidden = true;

  const hint = el('div', { class: 'sztb-field-hint' });
  hint.hidden = true;

  const warnBox = el('div', { class: 'sztb-note sztb-bkxk-warn' });
  warnBox.hidden = true;

  const formToolbar = el('div', { class: 'sztb-toolbar' }, addSegBtn, submitBtn, cancelBtn);
  const segField = el(
    'div',
    { class: 'sztb-field' },
    el('label', { class: 'sztb-field-label', text: '上课时间' }),
    segBox,
  );

  const formDetails = el(
    'details',
    { class: 'sztb-card-details' },
    el('summary', {}, formSummaryTitle, formSummaryMeta),
    el(
      'div',
      { class: 'sztb-card-details-body' },
      el('div', { class: 'sztb-field' }, el('label', { class: 'sztb-field-label', text: '课程名' }), nameInput),
      el('div', { class: 'sztb-field' }, el('label', { class: 'sztb-field-label', text: '教师' }), teacherInput),
      segField,
      formToolbar,
      hint,
    ),
  );
  formDetails.open = courses.length === 0;

  // ── 课程列表卡片 ──
  const listTitle = el('span', { class: 'sztb-card-title', text: '已添加' });
  const clearBtn = el('button', {
    class: 'sztb-btn',
    attrs: { type: 'button', 'data-variant': 'danger', 'data-size': 'sm' },
    text: '清空全部',
  });
  const listBox = el('div');
  const listCard = el(
    'section',
    { class: 'sztb-card' },
    el('div', { class: 'sztb-card-head' }, listTitle, clearBtn),
    listBox,
  );

  body.append(previewCard, warnBox, listCard, formDetails);
  root.append(offNote, body);

  function applyGate(): boolean {
    const on = isEnabled(SITE_ID, TOGGLE.CUSTOM_COURSES);
    offNote.hidden = on;
    body.hidden = !on;
    return on;
  }

  function guard(): boolean {
    if (applyGate()) return true;
    ctx.host.toast('「自定义课程」已在【设置】里关闭', 'warn');
    return false;
  }

  function showHint(text: string): void {
    hint.textContent = text;
    hint.hidden = false;
  }

  function hideHint(): void {
    hint.textContent = '';
    hint.hidden = true;
  }

  function patchSeg(index: number, patch: Partial<SegmentDraft>): void {
    const cur = segs[index];
    if (cur === undefined) return;
    segs[index] = { ...cur, ...patch };
  }

  function numInput(value: string, onChange: (v: string) => void): HTMLInputElement {
    const input = el('input', {
      class: 'sztb-input sztb-bkxk-num',
      attrs: { type: 'text', inputmode: 'numeric', maxlength: 2 },
    });
    input.value = value;
    input.addEventListener('input', () => onChange(input.value));
    return input;
  }

  function optionEl(value: string, label: string): HTMLOptionElement {
    const opt = el('option', { text: label });
    opt.value = value;
    return opt;
  }

  function paritySelect(value: ParityChoice, onChange: (v: ParityChoice) => void): HTMLSelectElement {
    const sel = el('select', { class: 'sztb-select sztb-bkxk-parity' });
    for (const [v, label] of PARITY_OPTIONS) sel.appendChild(optionEl(v, label));
    sel.value = value;
    sel.addEventListener('change', () => onChange(sel.value as ParityChoice));
    return sel;
  }

  function daySelect(value: string, onChange: (v: string) => void): HTMLSelectElement {
    const sel = el('select', { class: 'sztb-select sztb-bkxk-parity' });
    sel.appendChild(optionEl('', '—'));
    for (let d = 1; d <= 7; d += 1) sel.appendChild(optionEl(String(d), CN_WEEKDAY[d] ?? ''));
    sel.value = value;
    sel.addEventListener('change', () => onChange(sel.value));
    return sel;
  }

  function placeInput(value: string, onChange: (v: string) => void): HTMLInputElement {
    const input = el('input', {
      class: 'sztb-input',
      attrs: { type: 'text', placeholder: '例：致理楼L1-707', maxlength: 60 },
    });
    input.value = value;
    input.addEventListener('input', () => onChange(input.value));
    return input;
  }

  function line(...nodes: readonly (Node | string)[]): HTMLElement {
    const box = el('div', { class: 'sztb-bkxk-line' });
    for (const n of nodes) box.appendChild(typeof n === 'string' ? el('span', { class: 'sztb-bkxk-amp', text: n }) : n);
    return box;
  }

  function gridRow(key: string, control: HTMLElement): readonly HTMLElement[] {
    return [el('span', { class: 'sztb-bkxk-key', text: key }), control];
  }

  function buildSegRow(index: number, draft: SegmentDraft): HTMLElement {
    const block = el('div', { class: 'sztb-bkxk-seg' });
    const head = el('div', { class: 'sztb-bkxk-seghead' });
    head.appendChild(el('span', { text: `第 ${String(index + 1)} 段` }));
    if (segs.length > 1) {
      head.appendChild(
        el('button', {
          class: 'sztb-btn',
          attrs: { type: 'button', 'data-size': 'sm' },
          text: '删除这段',
          on: {
            click: () => {
              segs.splice(index, 1);
              renderSegs();
            },
          },
        }),
      );
    }
    block.appendChild(head);

    const grid = el('div', { class: 'sztb-bkxk-grid' });
    for (const node of gridRow('周次', line(numInput(draft.weekFrom, (v) => patchSeg(index, { weekFrom: v })), '到', numInput(draft.weekTo, (v) => patchSeg(index, { weekTo: v })), paritySelect(draft.parity, (v) => patchSeg(index, { parity: v }))))) grid.appendChild(node);
    for (const node of gridRow('星期', line(daySelect(draft.day, (v) => patchSeg(index, { day: v }))))) grid.appendChild(node);
    for (const node of gridRow('节次', line(numInput(draft.sectionFrom, (v) => patchSeg(index, { sectionFrom: v })), '到', numInput(draft.sectionTo, (v) => patchSeg(index, { sectionTo: v })), '节'))) grid.appendChild(node);
    for (const node of gridRow('地点', line(placeInput(draft.place, (v) => patchSeg(index, { place: v }))))) grid.appendChild(node);
    block.appendChild(grid);
    return block;
  }

  function renderSegs(): void {
    segBox.textContent = '';
    for (let i = 0; i < segs.length; i += 1) {
      const d = segs[i];
      if (d !== undefined) segBox.appendChild(buildSegRow(i, d));
    }
  }

  function renderWeekGrid(): void {
    const grid = buildCustomWeekGrid(courses);
    const stats = weekGridStats(grid);
    previewCard.hidden = stats.occupiedCells === 0;
    if (stats.occupiedCells === 0) return;

    gridMeta.textContent = stats.conflictCells > 0
      ? `${stats.occupiedCells} 节 · ${stats.conflictCells} 处冲突`
      : `${stats.activeCourseCount} 门 · ${stats.occupiedCells} 节`;
    gridMeta.dataset['tone'] = stats.conflictCells > 0 ? 'error' : 'accent';

    gridContainer.textContent = '';
    gridContainer.appendChild(el('div', { class: 'sztb-bkxk-gh', text: '' }));
    for (const d of SHORT_DAYS) gridContainer.appendChild(el('div', { class: 'sztb-bkxk-gh', text: d }));

    for (let s = 0; s < grid.length; s += 1) {
      gridContainer.appendChild(el('div', { class: 'sztb-bkxk-gs', text: String(s + 1) }));
      for (const cell of grid[s]!) {
        if (cell.entries.length === 0) {
          gridContainer.appendChild(el('div', { class: 'sztb-bkxk-gc' }));
          continue;
        }
        const first = cell.entries[0]!;
        const tipLines = cell.entries.map((e) => {
          const p = e.parity ? `(${e.parity})` : '';
          return `${e.name}｜${e.weekFrom}-${e.weekTo}周${p}${e.place ? `｜${e.place}` : ''}`;
        });
        if (cell.conflict) tipLines.unshift('⚠ 存在时间冲突');
        const label = cell.conflict
          ? '!'
          : cell.entries.length > 1
            ? `${first.name.slice(0, 1)}+`
            : first.name.slice(0, 2);
        const node = el('div', {
          class: 'sztb-bkxk-gc',
          text: label,
          attrs: { title: `${CN_WEEKDAY[cell.day]} 第${cell.section}节\n${tipLines.join('\n')}` },
          data: {
            filled: 'true',
            ...(cell.conflict ? { conflict: 'true' } : {}),
          },
        });
        if (!cell.conflict) node.style.background = first.color;
        gridContainer.appendChild(node);
      }
    }
  }

  function scrollToForm(): void {
    formDetails.scrollIntoView({ block: 'start' });
  }

  function resetForm(): void {
    editingId = null;
    nameInput.value = '';
    teacherInput.value = '';
    segs = [emptySegment()];
    renderSegs();
    hideHint();
    formSummaryTitle.textContent = '添加自定义课程';
    formSummaryMeta.textContent = courses.length === 0 ? '必填：课程名、时间与地点' : '点击展开录入';
    submitBtn.textContent = '添加';
    cancelBtn.hidden = true;
  }

  function submit(): void {
    if (!guard()) return;
    const name = nameInput.value.trim();
    const err = validateDraft(name, segs);
    if (err !== null) {
      showHint(err);
      ctx.host.toast(err, 'warn');
      return;
    }
    const place = placeFromDraft(segs);
    if (place === null) {
      const msg = '时间填得不完整，请检查周次 / 节次 / 星期 / 地点';
      showHint(msg);
      ctx.host.toast(msg, 'warn');
      return;
    }
    const parsed = parsePlace(place);
    if (parsed.length !== segs.length) {
      log.warn(`生成的时间文本与解析结果对不上：${place}`);
      const msg = '时间文本生成异常，已取消本次提交';
      showHint(msg);
      ctx.host.toast(msg, 'error');
      return;
    }

    const draft: CustomCourseDraft = { name, teacher: teacherInput.value.trim(), place };
    const editing = editingId;
    const next = editing === null
      ? appendCourse(courses, draft, makeCourseId(Date.now(), Math.random()))
      : updateCourse(courses, editing, draft);

    mutate(next);
    resetForm();
    if (editing !== null) formDetails.open = false;
    log.info(`${editing === null ? '添加' : '修改'}自定义课程「${name}」（${place}）`);
    ctx.host.toast(editing === null ? '已添加' : '已保存修改', 'success');
  }

  function beginEdit(course: CustomCourse): void {
    if (!guard()) return;
    const drafts = draftsFromText(course.place);
    editingId = course.id;
    nameInput.value = course.name;
    teacherInput.value = course.teacher;
    if (drafts.length === 0) {
      segs = [emptySegment()];
      const msg = '这门课原本的时间文本解析不出，已按默认值回填，请重新填写';
      showHint(msg);
      ctx.host.toast(msg, 'warn');
      log.warn(`自定义课程「${course.name}」的 place 解析不出：${course.place}`);
    } else {
      segs = drafts.map((d) => ({ ...d }));
      hideHint();
    }
    renderSegs();
    formSummaryTitle.textContent = `修改：${course.name}`;
    formSummaryMeta.textContent = '编辑中';
    submitBtn.textContent = '保存修改';
    cancelBtn.hidden = false;
    formDetails.open = true;
    scrollToForm();
  }

  function buildItem(course: CustomCourse): HTMLElement {
    const item = el('div', { class: 'sztb-bkxk-item', data: course.enabled ? {} : { off: 'true' } });
    const color = el('span', { class: 'sztb-bkxk-color' });
    color.style.background = course.color;
    item.appendChild(color);

    const toggle = el('input', { attrs: { type: 'checkbox', title: '参与冲突计算与课表注入' } });
    toggle.checked = course.enabled;
    toggle.addEventListener('change', () => {
      if (!guard()) {
        toggle.checked = course.enabled;
        return;
      }
      mutate(setCourseEnabled(courses, course.id, toggle.checked));
      log.info(`${toggle.checked ? '启用' : '停用'}自定义课程「${course.name}」`);
    });
    item.appendChild(toggle);

    const main = el('div', { class: 'sztb-bkxk-itemmain' });
    main.appendChild(el('span', { class: 'sztb-bkxk-name', text: course.name }));
    main.appendChild(el('span', { class: 'sztb-bkxk-meta', text: course.teacher === '' ? course.place : `${course.teacher} ｜ ${course.place}` }));
    const parsedCount = parsePlace(course.place).length;
    main.appendChild(
      el('span', {
        class: parsedCount === 0 ? 'sztb-bkxk-meta sztb-bkxk-bad' : 'sztb-bkxk-meta',
        text: parsedCount === 0
          ? '时间未解析：不参与冲突计算与课表注入（建议修改重填）'
          : `解析出 ${String(parsedCount)} 段`,
      }),
    );
    item.appendChild(main);

    const ops = el('div', { class: 'sztb-bkxk-ops' });
    ops.append(
      el('button', { class: 'sztb-btn', attrs: { type: 'button', 'data-size': 'sm' }, text: '修改', on: { click: () => beginEdit(course) } }),
      el('button', {
        class: 'sztb-btn',
        attrs: { type: 'button', 'data-variant': 'danger', 'data-size': 'sm' },
        text: '删除',
        on: {
          click: () => {
            if (!guard()) return;
            const wasEditing = editingId === course.id;
            mutate(removeCourse(courses, course.id));
            if (wasEditing) resetForm();
            log.info(`删除自定义课程「${course.name}」`);
            ctx.host.toast('已删除', 'success');
          },
        },
      }),
    );
    item.appendChild(ops);
    return item;
  }

  function renderList(): void {
    listBox.textContent = '';
    listTitle.textContent = `已添加（${String(courses.length)} 门）`;
    clearBtn.hidden = courses.length === 0;
    if (courses.length === 0) {
      listBox.appendChild(el('div', { class: 'sztb-empty', text: '还没有自定义课程。在下方展开表单添加第一门课。' }));
      return;
    }
    for (const c of courses) listBox.appendChild(buildItem(c));
  }

  function renderConflicts(): void {
    const n = countSelfConflicts(courses);
    if (n <= 0) {
      warnBox.hidden = true;
      warnBox.textContent = '';
      return;
    }
    warnBox.hidden = false;
    warnBox.textContent = `自定义课程间有 ${String(n)} 处时间冲突，已在周课表标红。`;
  }

  function mutate(next: readonly CustomCourse[]): void {
    courses = next;
    writeCustomCourses(next);
    renderWeekGrid();
    renderList();
    renderConflicts();
    refreshTimetable();
  }

  addSegBtn.addEventListener('click', () => {
    if (!guard()) return;
    if (segs.length >= DRAFT_LIMITS.MAX_SEGMENTS) {
      const msg = `最多 ${String(DRAFT_LIMITS.MAX_SEGMENTS)} 段`;
      showHint(msg);
      ctx.host.toast(msg, 'warn');
      return;
    }
    segs.push(emptySegment());
    renderSegs();
  });

  submitBtn.addEventListener('click', () => submit());
  cancelBtn.addEventListener('click', () => {
    resetForm();
    if (courses.length > 0) formDetails.open = false;
  });

  clearBtn.addEventListener('click', () => {
    if (!guard()) return;
    const n = courses.length;
    void ctx.host.confirm({
      title: '清空自定义课程',
      body: `确定要删除全部 ${String(n)} 门自定义课程吗？删除后无法恢复。`,
      danger: true,
      confirmText: '全部删除',
    }).then((ok) => {
      if (!ok) return;
      mutate([]);
      resetForm();
      formDetails.open = true;
      log.info(`清空自定义课程：删除 ${String(n)} 门`);
      ctx.host.toast('已清空', 'success');
    });
  });

  renderSegs();
  renderWeekGrid();
  renderList();
  renderConflicts();
  applyGate();
}
