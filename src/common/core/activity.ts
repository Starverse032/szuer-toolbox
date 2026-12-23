/**
 * 运行中活动状态广播（内存态，零 DOM 依赖）。
 *
 * 用于在不修改 `PanelApi` 契约的前提下，把「接管运行中 / AI 作答中 /
 * 抢课中 / 监控中」等实时状态同步给悬浮球呼吸光环、标题栏状态灯与标签栏圆点。
 */

export type ActivityKind = 'running' | 'warn' | 'error';

export interface ActivityItem {
  readonly id: string;
  readonly tabId?: string;
  readonly label: string;
  readonly kind: ActivityKind;
}

const activities = new Map<string, ActivityItem>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of [...listeners]) {
    try {
      fn();
    } catch {
      /* 单个订阅者异常不影响状态广播 */
    }
  }
}

const KIND_WEIGHT: Record<ActivityKind, number> = {
  running: 1,
  warn: 2,
  error: 3,
};

/** 更新或清除一条活动状态；传 `null` 表示结束并移除。 */
export function setActivity(id: string, item: Omit<ActivityItem, 'id'> | null): void {
  if (item === null) {
    if (!activities.delete(id)) return;
    emit();
    return;
  }
  const prev = activities.get(id);
  if (prev !== undefined && prev.tabId === item.tabId && prev.label === item.label && prev.kind === item.kind) {
    return;
  }
  activities.set(id, { id, ...item });
  emit();
}

/** 当前全部活动项（按严重度从高到低、再按插入顺序）。 */
export function activeActivities(): readonly ActivityItem[] {
  return [...activities.values()].sort((a, b) => KIND_WEIGHT[b.kind] - KIND_WEIGHT[a.kind]);
}

/** 某个标签页当前最高优先级的活动状态，无则 `null`。 */
export function tabActivityKind(tabId: string): ActivityKind | null {
  let best: ActivityKind | null = null;
  for (const item of activities.values()) {
    if (item.tabId !== tabId) continue;
    if (best === null || KIND_WEIGHT[item.kind] > KIND_WEIGHT[best]) {
      best = item.kind;
    }
  }
  return best;
}

/** 订阅活动状态变化，返回退订函数。 */
export function subscribeActivity(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** 仅供测试重置内存状态。 */
export function __resetActivityForTest(): void {
  activities.clear();
  listeners.clear();
}
