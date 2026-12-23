import { describe, it, assert, assertDeepEqual, assertEqual } from '../harness.ts';
import {
  __resetActivityForTest,
  activeActivities,
  setActivity,
  subscribeActivity,
  tabActivityKind,
} from '../../src/common/core/activity.ts';
import { maskSecretValue } from '../../src/common/core/diagnostics.ts';
import { BALL_SIZE, snapBallToEdge, VIEWPORT_MARGIN } from '../../src/common/ui/panel-geometry.ts';
import { formatReviewMarkdown } from '../../src/sites/uooc/tabs/monitor.ts';
import type { monitorState } from '../../src/sites/uooc/ai/monitor.ts';

type QuizProgress = NonNullable<ReturnType<typeof monitorState>['quiz']>;

describe('common/core/activity —— 活动状态广播', () => {
  it('按优先级聚合活动项并通知订阅者', () => {
    __resetActivityForTest();
    let calls = 0;
    const off = subscribeActivity(() => { calls += 1; });

    setActivity('a', { tabId: 'uooc:ai', label: 'AI 作答中', kind: 'running' });
    setActivity('b', { tabId: 'uooc:ai', label: '需处理', kind: 'warn' });
    assertEqual(tabActivityKind('uooc:ai'), 'warn');
    assertEqual(activeActivities()[0]?.id, 'b');
    assertEqual(calls, 2);

    // 相同状态不重复通知
    setActivity('b', { tabId: 'uooc:ai', label: '需处理', kind: 'warn' });
    assertEqual(calls, 2);

    setActivity('b', null);
    assertEqual(tabActivityKind('uooc:ai'), 'running');
    setActivity('a', null);
    assertEqual(tabActivityKind('uooc:ai'), null);
    assertEqual(activeActivities().length, 0);
    off();
  });
});

describe('common/core/diagnostics —— 敏感字段打码', () => {
  it('保留首尾字符并对中间部分打码', () => {
    assertEqual(maskSecretValue('ab'), '••');
    assertEqual(maskSecretValue('12345'), '1•••5');
    assertEqual(maskSecretValue('2024123456'), '20••••56');
  });
});

describe('common/ui/panel-geometry —— 悬浮球贴边吸附', () => {
  it('距左右边缘小于阈值时吸附贴边，中间位置保持不变', () => {
    assertDeepEqual(snapBallToEdge({ left: 18, top: 200 }, 1280, 24), { left: VIEWPORT_MARGIN, top: 200 });
    assertDeepEqual(
      snapBallToEdge({ left: 1280 - BALL_SIZE - 20, top: 200 }, 1280, 24),
      { left: 1280 - BALL_SIZE - VIEWPORT_MARGIN, top: 200 },
    );
    assertDeepEqual(snapBallToEdge({ left: 500, top: 200 }, 1280, 24), { left: 500, top: 200 });
  });
});

describe('sites/uooc/tabs/monitor —— Markdown 答题汇总导出', () => {
  it('输出结构化 Markdown 含题号、答案、说明与备注', () => {
    const quiz: QuizProgress = {
      tid: '12345',
      phase: 'reviewing',
      done: 1,
      total: 1,
      message: '',
      courseLabel: '高等数学',
      hasCourseContext: false,
      questions: [
        {
          qid: 'q1',
          no: 1,
          typeText: '单选',
          status: 'answered',
          requests: 1,
          samples: ['A'],
          answer: 'A',
          explanation: '由极限定义得 A',
          note: '',
          incomplete: false,
        },
      ],
    };
    const md = formatReviewMarkdown(quiz);
    assert(md.includes('tid: 12345'), '应包含试卷 tid');
    assert(md.includes('高等数学'), '应包含课程名称');
    assert(md.includes('### 第 1 题（单选）'), '应包含题号与题型');
    assert(md.includes('**答案**：A'), '应包含答案');
    assert(md.includes('由极限定义得 A'), '应包含解题说明');
  });
});
