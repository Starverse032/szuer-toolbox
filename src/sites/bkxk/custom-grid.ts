/**
 * 迷你周课表（7 天 × 13 节）纯函数模型。
 *
 * 从启用的 `CustomCourse[]` 计算每一格落入的课程与周次冲突，
 * 供【自定义】标签页渲染可视化周视图网格。零 DOM 依赖，可直接单测。
 */

import type { CustomCourse } from '../../common/custom/courses.ts';
import { parsePlace } from './time.ts';
import type { Parity } from './time.ts';

export const GRID_DAYS = 7;
export const GRID_SECTIONS = 13;

interface GridEntry {
  readonly courseId: string;
  readonly name: string;
  readonly color: string;
  readonly place: string;
  readonly weekFrom: number;
  readonly weekTo: number;
  readonly parity: Parity;
}

export interface GridCell {
  /** 1..7 */
  readonly day: number;
  /** 1..13 */
  readonly section: number;
  readonly entries: readonly GridEntry[];
  /** 存在两门不同课程且周次有交集时为 true */
  readonly conflict: boolean;
}

export interface WeekGridStats {
  readonly occupiedCells: number;
  readonly conflictCells: number;
  readonly activeCourseCount: number;
}

function weeksOverlap(a: GridEntry, b: GridEntry): boolean {
  const from = Math.max(a.weekFrom, b.weekFrom);
  const to = Math.min(a.weekTo, b.weekTo);
  if (from > to) return false;
  for (let w = from; w <= to; w += 1) {
    const aRuns = a.parity === null || (a.parity === '单' ? w % 2 === 1 : w % 2 === 0);
    const bRuns = b.parity === null || (b.parity === '单' ? w % 2 === 1 : w % 2 === 0);
    if (aRuns && bRuns) return true;
  }
  return false;
}

function hasCellConflict(entries: readonly GridEntry[]): boolean {
  for (let i = 0; i < entries.length; i += 1) {
    for (let j = i + 1; j < entries.length; j += 1) {
      const a = entries[i]!;
      const b = entries[j]!;
      if (a.courseId !== b.courseId && weeksOverlap(a, b)) return true;
    }
  }
  return false;
}

/** 构造 `[section-1][day-1]` 二维周课表网格。停用课程不入网格。 */
export function buildCustomWeekGrid(courses: readonly CustomCourse[]): GridCell[][] {
  const buckets: GridEntry[][][] = Array.from({ length: GRID_SECTIONS }, () =>
    Array.from({ length: GRID_DAYS }, () => []),
  );

  for (const course of courses) {
    if (!course.enabled) continue;
    const segs = parsePlace(course.place);
    for (const seg of segs) {
      if (seg.day === null || seg.day < 1 || seg.day > GRID_DAYS) continue;
      const from = Math.max(1, seg.sectionFrom);
      const to = Math.min(GRID_SECTIONS, seg.sectionTo);
      if (from > to) continue;
      const entry: GridEntry = {
        courseId: course.id,
        name: course.name,
        color: course.color || '#e8f2fd',
        place: seg.place,
        weekFrom: seg.weekFrom,
        weekTo: seg.weekTo,
        parity: seg.parity,
      };
      for (let s = from; s <= to; s += 1) {
        buckets[s - 1]![seg.day - 1]!.push(entry);
      }
    }
  }

  return buckets.map((row, sIdx) =>
    row.map((entries, dIdx) => ({
      day: dIdx + 1,
      section: sIdx + 1,
      entries,
      conflict: hasCellConflict(entries),
    })),
  );
}

/** 汇总网格统计指标。 */
export function weekGridStats(grid: readonly (readonly GridCell[])[]): WeekGridStats {
  let occupiedCells = 0;
  let conflictCells = 0;
  const courseIds = new Set<string>();
  for (const row of grid) {
    for (const cell of row) {
      if (cell.entries.length === 0) continue;
      occupiedCells += 1;
      if (cell.conflict) conflictCells += 1;
      for (const e of cell.entries) courseIds.add(e.courseId);
    }
  }
  return { occupiedCells, conflictCells, activeCourseCount: courseIds.size };
}
