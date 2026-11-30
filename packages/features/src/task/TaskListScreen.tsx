import { useCallback, useId, useMemo } from 'react';
import type { Instant, LocalDate, Task, TaskId, TaskList } from '@todolist/core';
import {
  addDays,
  compareTasks,
  daysFromToday,
  isOverdue,
  listDisplayName,
  startOfWeek,
} from '@todolist/core';
import { EmptyState, useTranslation } from '@todolist/ui';
import { useNowInstant } from '../shared/useNow';
import { QuickAdd } from './QuickAdd';
import { TaskListRow } from './TaskListRow';
import './task-list.css';

/*
 * The flat, date-grouped list behind the sidebar's 今天 / 最近7天 shortcuts.
 *
 * This screen owns grouping and layout only. It receives an already-filtered
 * task set, renders the shared `TaskListRow` unchanged for every row, and
 * leaves creation to `QuickAdd` (which writes through the services in context
 * and bumps the shared revision itself).
 */

export type DueGroupKey = 'overdue' | 'today' | 'tomorrow' | 'this-week' | 'later' | 'undated';

export interface DueGroup {
  readonly key: DueGroupKey;
  readonly label: string;
  readonly tasks: readonly Task[];
}

/** Product order. Empty groups are dropped, never rendered as a blank header. */
const GROUP_ORDER: readonly DueGroupKey[] = ['overdue', 'today', 'tomorrow', 'this-week', 'later', 'undated'];

/** Message key per group; labels are resolved in the component (needs `t`). */
export const GROUP_LABEL_KEY = {
  overdue: 'list.groups.overdue',
  today: 'list.groups.today',
  tomorrow: 'list.groups.tomorrow',
  'this-week': 'list.groups.thisWeek',
  later: 'list.groups.later',
  undated: 'list.groups.undated',
} as const satisfies Record<DueGroupKey, string>;

/**
 * Which group a task's local due date belongs to.
 *
 * `lastDayOfWeek` is the distance in days from `today` to the current week's
 * Sunday (the app's Monday-first week — see `startOfWeek`). When today itself
 * is Sunday it is 0, so 本周内 is empty and anything past tomorrow is 之后.
 * All arithmetic comes from core's `daysFromToday`; nothing here re-derives
 * a date difference.
 */
export function dueGroupOf(task: Pick<Task, 'dueDate'>, today: LocalDate, lastDayOfWeek: number): DueGroupKey;
export function dueGroupOf(
  task: Task,
  today: LocalDate,
  lastDayOfWeek: number,
  now: Instant,
): DueGroupKey;
export function dueGroupOf(
  task: Pick<Task, 'dueDate'> | Task,
  today: LocalDate,
  lastDayOfWeek: number,
  now?: Instant,
): DueGroupKey {
  if (task.dueDate === null) return 'undated';
  /*
   * 先问时钟，再问日历。
   *
   * 原来这里只比日期：一件「今天 09:00」的事，在 10:00 时 `diff === 0`，
   * 落进 `today` 组；同一行上的 `isOverdue` 却已经把它标成迟到（四象限
   * 里它也已经自己走进 Q1）。同一屏两个答案。有完整 Task 且有 `now` 时
   * 以时钟为准，否则退回纯日期 —— 和 `quadrantOf` 用 `'status' in task`
   * 区分两种读法是同一条约定。
   */
  if (now !== undefined && 'status' in task && isOverdue(task, now)) return 'overdue';
  const diff = daysFromToday(task.dueDate, today);
  if (diff < 0) return 'overdue';
  if (diff === 0) return 'today';
  if (diff === 1) return 'tomorrow';
  if (diff <= lastDayOfWeek) return 'this-week';
  return 'later';
}

/**
 * Which tasks belong on the flat list.
 *
 * 只放**还没做完**的事。这条原来漏了：一件昨天打勾的任务和一件真正逾期的
 * 任务一起躺在「已逾期」组里，一条划掉的行顶着红色过期徽标 —— 真机截图里
 * 就是这么显示的（「完成：整理上周纪要」）。完成的事自有去处：四象限卡底部
 * 那行「已完成 N」。
 *
 * `dueGroupOf` 的契约是「按日期分组」，它不该替调用方判断完成态；过滤属于
 * 进这一屏之前的那一步，所以它单独一个函数。
 */
export function flatListTasks(tasks: readonly Task[]): readonly Task[] {
  return tasks.filter((task) => task.status === 'open');
}

/**
 * Pure grouping used by `TaskListScreen`.
 *
 * Tasks are bucketed by due date, each bucket is ordered with core's
 * `compareTasks` (open before done, then by due instant, then creation), and
 * empty buckets are omitted. The input array is never mutated.
 */
export function groupTasksByDue(
  tasks: readonly Task[],
  today: LocalDate,
  labelFor: (key: DueGroupKey) => string = (key) => GROUP_LABEL_KEY[key],
  now?: Instant,
): readonly DueGroup[] {
  const lastDayOfWeek = daysFromToday(addDays(startOfWeek(today), 6), today);

  const buckets: Record<DueGroupKey, Task[]> = {
    overdue: [],
    today: [],
    tomorrow: [],
    'this-week': [],
    later: [],
    undated: [],
  };
  for (const task of tasks) {
    const key =
      now === undefined
        ? dueGroupOf(task, today, lastDayOfWeek)
        : dueGroupOf(task, today, lastDayOfWeek, now);
    buckets[key].push(task);
  }

  const groups: DueGroup[] = [];
  for (const key of GROUP_ORDER) {
    const bucket = buckets[key];
    if (bucket.length === 0) continue;
    bucket.sort(compareTasks);
    groups.push({ key, label: labelFor(key), tasks: bucket });
  }
  return groups;
}

export interface TaskListScreenProps {
  tasks: readonly Task[];
  lists: readonly TaskList[];
  today: LocalDate;
  onOpenTask: (id: TaskId) => void;
  onToggle: (id: TaskId, source: 'checkbox' | 'row') => void;
  onDelete: (id: TaskId) => void;
  fresh: ReadonlySet<TaskId>;
  /**
   * 是否在顶部显示快速添加框。
   *
   * 原来这是一个回调（`onCreate`），但 `QuickAdd` 自己就写库、自己刷新，
   * 这个回调从来没人用 —— 于是 Shell 一直没传，添加框**从来没显示过**。
   * 一个永远不传的可选回调不是能力开关，是漏接。改成布尔量，默认开。
   */
  showQuickAdd?: boolean;
}

/**
 * Flat task list grouped by due date.
 *
 * `lists` is used for one thing only: a row with no date shows the name (and
 * colour) of the list it belongs to, because this screen mixes lists together
 * and "no date" would otherwise be a column of bare dashes. A single-list
 * surface does not need it, which is why `TaskListRow` treats it as optional.
 */
export function TaskListScreen({
  tasks,
  lists,
  today,
  onOpenTask,
  onToggle,
  onDelete,
  fresh,
  showQuickAdd = true,
}: TaskListScreenProps) {
  const { t } = useTranslation('task');
  const { t: tLists } = useTranslation('lists');
  const now = useNowInstant(true) as Instant;
  const groups = useMemo(
    () => groupTasksByDue(tasks, today, (key) => t(GROUP_LABEL_KEY[key]), now),
    [tasks, today, t, now],
  );
  const baseId = useId();

  /**
   * 未排期那一行的归属。系统收集箱显示目录里的词（跟随语言切换），
   * 用户自建清单保留它存下来的名字 —— 与板上同一个规则。
   */
  const listLabelOf = useCallback(
    (task: Task): string => {
      const list = lists.find((l) => l.id === task.listId);
      const inboxWord = tLists('quadrant.inbox');
      return list === undefined ? inboxWord : listDisplayName(list, inboxWord);
    },
    [lists, tLists],
  );

  return (
    <div className="flat-screen">
      {/*
        QuickAdd 是自给自足的：它通过 context 里的服务自己写库、自己刷新
        共享 revision，这一屏不需要为「创建成功」做任何事。
      */}
      {showQuickAdd ? <QuickAdd today={today} /> : null}

      {groups.length === 0 ? (
        <div className="flat-empty">
          <EmptyState message={t('list.empty')} />
        </div>
      ) : (
        groups.map((group) => {
          const headingId = `${baseId}-${group.key}`;
          return (
            <section
              key={group.key}
              className={`flat-group flat-group--${group.key}`}
              aria-labelledby={headingId}
            >
              <h2 className="flat-group__head" id={headingId}>
                {group.key === 'overdue' || group.key === 'today' ? (
                  <span className={`flat-group__dot flat-group__dot--${group.key}`} aria-hidden="true" />
                ) : null}
                <span className="flat-group__label">{group.label}</span>
                <span className="flat-group__count">{group.tasks.length}</span>
              </h2>
              <ul className="flat-group__list">
                {group.tasks.map((task) => (
                  <li key={task.id} className="flat-group__item">
                    <TaskListRow
                      task={task}
                      today={today}
                      now={now}
                      /*
                       * 这一屏跨清单混排（今天 / 最近 7 天 / 全部），
                       * 所以未排期的行必须说清它属于哪个清单 ——
                       * 否则「无日期」那一组是一列光秃秃的减号。
                       */
                      fallbackLabel={listLabelOf(task)}
                      fallbackColor={lists.find((l) => l.id === task.listId)?.color}
                      onOpen={onOpenTask}
                      onToggle={onToggle}
                      onDelete={onDelete}
                      fresh={fresh.has(task.id)}
                    />
                  </li>
                ))}
              </ul>
            </section>
          );
        })
      )}
    </div>
  );
}
