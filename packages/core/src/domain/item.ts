import type { CalendarEvent, DuePeriod, Instant, LocalDate, Recurrence, Task, TaskStatus } from './types.js';
import { localDateOf } from '../shared/date.js';

/**
 * 一个概念（ADR 0008）。
 *
 * 产品里没有「任务」和「日程」两种东西 —— 只有**一件事**，区别只在
 * **时间说到多细**。`Item` 是这一件事的唯一表示。
 *
 * ## 为什么 time 档有两个时间字段，而粗档只有日期
 *
 * `LocalDate` 不是 `Instant`。「周五」这一整天没有对应的时刻：
 * 拿本地午夜代表它是伪造的，会让「今天的事在 00:00:01 就过期」
 * （`isOverdue` 的注释记着这个坑）。
 *
 * 所以：
 * - `none`   —— 两个都是 null
 * - `day`    —— `dueDate` 有值，时刻为 null
 * - `period` —— `dueDate` + `duePeriod`
 * - `time`   —— `startAt` / `endAt` 有值，`dueDate` 冗余存一份供日历定位
 *
 * 读哪个字段由 `granularity` 决定，**不要让一个字段兼任两件事**。
 */
export type Granularity = 'none' | 'day' | 'period' | 'time';

export interface Item {
  readonly id: string;
  readonly listId: string;
  readonly title: string;
  readonly notes: string;
  readonly status: TaskStatus;

  /** 艾森豪威尔两轴。象限是派生的，不入库（ADR 0003 / 0007）。 */
  readonly important: boolean;
  /** 用户标的紧急；时钟推上来的那份由 `urgencyOf` 现算，不落库。 */
  readonly urgent: boolean;

  readonly granularity: Granularity;

  /**
   * `time` 档的起点。其余档为 null —— 刻意不用伪造的午夜填充，
   * 否则「某天」和「某天 00:00」在数据上就分不开了。
   */
  readonly startAt: Instant | null;
  /** `time` 档的终点。null = 没有明确时长（一个瞬间）。 */
  readonly endAt: Instant | null;
  /** 本地日期。`day` / `period` 档的唯一时间字段；`time` 档冗余一份。 */
  readonly dueDate: LocalDate | null;
  /** `period` 档的半天桶。 */
  readonly duePeriod: DuePeriod | null;

  /**
   * ADR 0006：这件事**占用**时间，还是只是一个**意图**。
   *
   * 占用（出差、度假、一场会议）在日历上有资格占地方；意图（「这周写完」）
   * 只该计数。B 阶段只建列并回填历史日程，写入口在 C 阶段。
   */
  readonly blocksTime: boolean;

  readonly recurrence: Recurrence | null;
  readonly completedAt: Instant | null;
  readonly createdAt: Instant;
  readonly updatedAt: Instant;
}

/**
 * 创建一条条目。字段与 `Item` 同形，去掉由存储决定的那些
 * （id、三个时间戳）。`granularity` 默认 `none`，所以最简创建是
 * 「给个清单和标题」—— 和用户的心智一致：先记下来，再决定说到多细。
 */
export type NewItem = Pick<Item, 'listId' | 'title'> &
  Partial<Omit<Item, 'id' | 'listId' | 'title' | 'createdAt' | 'updatedAt'>>;

/** 改一条条目。`id` 与时间戳不可改。 */
export type ItemPatch = Partial<Omit<Item, 'id' | 'createdAt' | 'updatedAt'>>;

/**
 * 把一条历史任务读成条目。
 *
 * 这是 v6 迁移的**唯一**规则来源 —— 迁移 SQL 和内存适配器都调它，
 * 免得两处各写一遍、越想越不一样。
 *
 * 关键取舍：旧 `due_at` 在 day/period 档里存的是伪造的本地午夜。
 * 搬过去之前必须**丢掉**它，否则迁移会把「伪造」洗成「真值」，
 * 而这个 bug 只有在用户第一次看到「今天的事在 00:00 就过期了」时才暴露。
 */
export function itemFromTask(task: Task): Item {
  const granularity: Granularity =
    task.dueDate === null
      ? 'none'
      : !task.allDay
        ? 'time'
        : task.duePeriod === null
          ? 'day'
          : 'period';

  return {
    id: task.id,
    listId: task.listId,
    title: task.title,
    notes: task.notes,
    status: task.status,
    important: task.important,
    urgent: task.urgent,
    granularity,
    // 只有 time 档保留时刻；其余档的 dueAt 是伪造的本地午夜。
    startAt: granularity === 'time' ? task.dueAt : null,
    endAt: null,
    dueDate: task.dueDate,
    duePeriod: granularity === 'period' ? task.duePeriod : null,
    blocksTime: false,
    recurrence: task.recurrence,
    completedAt: task.completedAt,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
  };
}

/**
 * 把一条历史日程读成条目。
 *
 * 日程**总是** `time` 档 —— 它有真实的起止时刻，哪怕 `allDay` 为真
 * （那是「一整天」的会议，仍然是一个有始有终的区间）。
 *
 * `blocksTime = true`：日程是占用（ADR 0006）。它占了你的那段时间，
 * 你只能围着它安排别的事。
 *
 * `status = 'open'`、`important/urgent = 0`：日程没有完成态，也没有
 * 象限判断 —— 这两件事都是任务才有的概念。
 */
export function itemFromEvent(event: CalendarEvent): Item {
  return {
    id: event.id,
    listId: event.listId ?? '',
    title: event.title,
    notes: event.notes,
    status: 'open',
    important: false,
    urgent: false,
    granularity: 'time',
    startAt: event.startAt,
    endAt: event.endAt,
    dueDate: itemLocalDate(event.startAt),
    duePeriod: null,
    blocksTime: true,
    recurrence: null,
    completedAt: null,
    createdAt: event.createdAt,
    updatedAt: event.updatedAt,
  };
}

/**
 * 一个 instant 的**本地**日期 —— 复用 `shared/date.ts` 里那份。
 *
 * 不要在这里另写一个用 `Date` getter 的版本：那个在 DST 边界上会和
 * Temporal 版静默不一致，而「日期差一天」正是这类 bug 最难被发现的地方。
 * 也不要 `iso.slice(0, 10)`：那是 UTC 日期，东八区晚上 8 点的事件在
 * UTC 已经是第二天，会画到明天的格子里。
 */
export function itemLocalDate(instant: Instant): LocalDate {
  return localDateOf(instant);
}

/**
 * 条目 → 任务形状。只给**还没迁移**的读路径用（过渡期的兼容层）。
 *
 * 为什么需要它：B 阶段分两步落地，`UnitOfWork.items` 先存在，但
 * `TaskService` / `CalendarService` 仍按 `Task` 读。与其让每个调用点
 * 自己把 Item 摊平回 Task（十几种写法，总有一处漏字段），不如只写一份。
 */
export function taskFromItem(item: Item): Task {
  const dueAt: Instant | null =
    item.granularity === 'time'
      ? item.startAt
      : // day / period 档历史上就是这么存的：本地午夜。读回时补上，
        // 好让没改动的 `isOverdue` / `formatDue` 继续按老规矩工作。
        item.dueDate === null
        ? null
        : (localMidnightOf(item.dueDate) as Instant);

  return {
    id: item.id as Task['id'],
    listId: item.listId as Task['listId'],
    title: item.title,
    notes: item.notes,
    status: item.status,
    important: item.important,
    urgent: item.urgent,
    dueAt,
    dueDate: item.dueDate,
    allDay: item.granularity === 'day' || item.granularity === 'period',
    duePeriod: item.duePeriod,
    recurrence: item.recurrence,
    completedAt: item.completedAt,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  };
}

function localMidnightOf(date: LocalDate): string {
  return new Date(
    Number(date.slice(0, 4)),
    Number(date.slice(5, 7)) - 1,
    Number(date.slice(8, 10)),
  ).toISOString();
}
