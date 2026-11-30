import type { DuePeriod, LocalDate, Task } from '@todolist/core';
import { daysFromToday, duePrecisionOf } from '@todolist/core';
import { formatDueDate, periodLabel } from './due-label';

/**
 * 时间阶梯：一件事「说到多细」决定它长什么形状（ADR 0004 §2）。
 *
 * 产品只有四个精度（`DuePrecision`），但**形状有五种**——因为「某天」和
 * 「半天」虽然都是 `allDay`，用户说的却是两件事：
 *
 *   day     「某天」     一整天     方角实线，实心底
 *   period  「某天下午」  半天       圆角实线，实心底
 *   time    「几点」     一个时刻    深实心 + 钟表
 *   none    「不限」     没有时间    只剩一枚清单点
 *
 * 这里只做**归类**，不做排版。两个行组件（`QuadrantRow` / `TaskListRow`）
 * 必须共用这一个函数，否则同一件事在板上和清单上会有两种形状 —— 那正是
 * v2 之前那版「七个格子七件事」的同一类错误，只是换了个表面。
 */
export type LadderRung = 'none' | 'day' | 'period' | 'time';

export function rungOf(task: Pick<Task, 'dueDate' | 'dueAt' | 'allDay' | 'duePeriod'>): LadderRung {
  // `duePrecisionOf` 已经是这四档的**唯一**判定（day/period 的拆分就在里面），
  // 再写一遍 switch 只会给它第二份真相。
  return duePrecisionOf(task);
}

/**
 * 行上的时间文字，按档拆成两段：
 *
 *   - `lead`  较粗的那一半（日期 / 半天 / 没有）
 *   - `main`  较细的那一半（时刻 / 半天名）
 *
 * 拆开是因为 CSS 要让两段用不同的字重和颜色（`design/v2` 的 `.lad__pre`）。
 * 拼成一个字符串再做 `slice` 会在中文和英文里各错一次。
 *
 * `time` 档返回的是 24 小时 `HH:MM`，不是翻译过的「下午 3 点」—— 行上的
 * 时间是读数，不是句子。
 */
export interface LadderLabel {
  readonly rung: LadderRung;
  /** 日期措辞（今天/周五/12月3日）。`none` 档为空串。 */
  readonly lead: string;
  /** 时刻或半天名。`day` / `none` 档为空串。 */
  readonly main: string;
  /** 整段文字的纯文本形式，给 `title` 与无障碍标签用。 */
  readonly text: string;
}

export function ladderLabel(
  task: Pick<Task, 'dueDate' | 'dueAt' | 'allDay' | 'duePeriod'>,
  today: LocalDate,
  lng?: string,
): LadderLabel {
  const rung = rungOf(task);
  if (rung === 'none' || task.dueDate === null) {
    return { rung, lead: '', main: '', text: '' };
  }
  const date = formatDueDate(task.dueDate, today, lng);

  if (rung === 'day') {
    return { rung, lead: date, main: '', text: date };
  }

  if (rung === 'period') {
    // `duePrecisionOf` 的 period 档保证 `duePeriod` 非空；这里的兜底只是
    // 让类型收敛，不会在真实数据上走到。
    const period: DuePeriod = task.duePeriod ?? 'morning';
    const name = periodLabel(period, lng);
    return { rung, lead: date, main: name, text: `${date} ${name}` };
  }

  const clock = clockOf(task.dueAt);
  if (clock === '') {
    // 精度说「时刻」，但 `dueAt` 读不出来。退回「某天」而不是画一个空钟：
    // 形状必须跟着**能显示出来的信息**走，否则用户看到一枚时钟却读不到时间。
    return { rung: 'day', lead: date, main: '', text: date };
  }
  return { rung, lead: date, main: clock, text: `${date} ${clock}` };
}

/**
 * `dueAt` 的本地钟面 `HH:MM`。
 *
 * 与 `TaskDetailPanel` 里那份是同一个算法；放在这里是为了让行组件不必
 * 为了一个时刻去 import 一个 26KB 的面板。
 */
export function clockOf(instant: string | null): string {
  if (instant === null) return '';
  const d = new Date(instant);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * 一档的「粗细」排序：粗窗口在前（ADR 0004 §2 的排序规则）。
 *
 * 现在只有四档，区间（week/month/range）还没进模型；等 B 阶段加上，
 * 它们排在 `day` 之前 —— 这里留了位置，但**不预先编号**，
 * 因为编号一旦写死，加档时就没人会想起来改它。
 */
const RUNG_RANK: Record<LadderRung, number> = {
  none: 4,
  time: 3,
  period: 2,
  day: 1,
};

/** 同一屏内按时间阶梯排序用。未排期永远在最后。 */
export function compareRung(
  a: Pick<Task, 'dueDate' | 'dueAt' | 'allDay' | 'duePeriod'>,
  b: Pick<Task, 'dueDate' | 'dueAt' | 'allDay' | 'duePeriod'>,
): number {
  return RUNG_RANK[rungOf(a)] - RUNG_RANK[rungOf(b)];
}

/**
 * 今天到期吗？——形状不变，但行上要有一枚「今天」的强调。
 *
 * 和 `daysFromToday` 走同一条路，不自己比字符串：`LocalDate` 是 `YYYY-MM-DD`，
 * 字符串比较虽然也对，但那样就绕开了仓库里唯一的日期算术。
 */
export function isToday(task: Pick<Task, 'dueDate'>, today: LocalDate): boolean {
  return task.dueDate !== null && daysFromToday(task.dueDate, today) === 0;
}
