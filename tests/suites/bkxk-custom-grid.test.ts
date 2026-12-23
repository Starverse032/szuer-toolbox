import { describe, it, assert, assertEqual } from '../harness.ts';
import type { CustomCourse } from '../../src/common/custom/courses.ts';
import { buildCustomWeekGrid, GRID_DAYS, GRID_SECTIONS, weekGridStats } from '../../src/sites/bkxk/custom-grid.ts';

function course(partial: Partial<CustomCourse> & Pick<CustomCourse, 'id' | 'name' | 'place'>): CustomCourse {
  return {
    teacher: '',
    color: '#e8f2fd',
    enabled: true,
    ...partial,
  };
}

describe('sites/bkxk/custom-grid —— 迷你周课表模型', () => {
  it('生成 7×13 网格并过滤停用课程', () => {
    const grid = buildCustomWeekGrid([
      course({ id: 'c1', name: '高数', place: '1-16周星期一1-2节L1-101' }),
      course({ id: 'c2', name: '停用课', place: '1-16周星期一1-2节L1-102', enabled: false }),
    ]);
    assertEqual(grid.length, GRID_SECTIONS);
    assertEqual(grid[0]!.length, GRID_DAYS);
    assertEqual(grid[0]![0]!.entries.length, 1);
    assertEqual(grid[1]![0]!.entries.length, 1);
    assertEqual(grid[0]![0]!.conflict, false);
    const stats = weekGridStats(grid);
    assertEqual(stats.occupiedCells, 2);
    assertEqual(stats.conflictCells, 0);
    assertEqual(stats.activeCourseCount, 1);
  });

  it('单双周错峰不标冲突，周次重叠时标为冲突', () => {
    const noConflict = buildCustomWeekGrid([
      course({ id: 'c1', name: '单周实验', place: '1-16周(单)星期三3-4节A1' }),
      course({ id: 'c2', name: '双周实验', place: '1-16周(双)星期三3-4节A2' }),
    ]);
    assertEqual(noConflict[2]![2]!.entries.length, 2);
    assertEqual(noConflict[2]![2]!.conflict, false, '单周与双周不应冲突');

    const conflict = buildCustomWeekGrid([
      course({ id: 'c1', name: '线代', place: '1-12周星期三3-4节A1' }),
      course({ id: 'c2', name: '大物', place: '5-16周星期三3-4节A2' }),
    ]);
    assertEqual(conflict[2]![2]!.conflict, true, '第 5~12 周重叠应标冲突');
    assertEqual(weekGridStats(conflict).conflictCells, 2);
    assert(weekGridStats(conflict).activeCourseCount === 2, '冲突时应统计到 2 门启用课程');
  });
});
