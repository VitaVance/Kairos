# ADR 0008：一张表，一个概念

> 状态：已采纳（阶段 B）
> 依据：ADR 0004（一个概念、时间阶梯）、ADR 0006（区间不是日历条目）、
> ADR 0007（紧急由时钟派生，已落地）
> 取代：`UnitOfWork` 的双仓库结构（`tasks` + `events`）

---

## 1. 问题

产品内部是**两个概念**，v2 的全部主张是**一个**。

```
tasks   id list_id title notes status important urgent
        due_at due_date all_day due_period recurrence completed_at …
events  id list_id title notes start_at end_at all_day …
```

后果不是抽象的：

| 症状 | 根因 |
| --- | --- |
| 一件事在「任务」里能勾紧急，在「日程」里不能 | `events` 没有 `important` / `urgent` |
| 同一件事有两个编辑器（666 行 + 559 行） | 两个类型、两套字段 |
| 捕获时必须猜「这是任务还是日程」 | 两个创建入口 |
| 「改时间」的逻辑写了两遍，各修各的 bug | `dueAt` 与 `startAt` 是同一件事的两个名字 |

---

## 2. 决定

### 2.1 `Item` 是唯一的领域对象

```ts
export type ItemId = Brand<string, 'ItemId'>;
export type Granularity = 'none' | 'day' | 'period' | 'time';

export interface Item {
  readonly id: ItemId;
  readonly listId: ListId;
  readonly title: string;
  readonly notes: string;
  readonly status: TaskStatus;          // 'open' | 'done'

  readonly important: boolean;
  readonly urgent: boolean;             // 用户标的；时钟另算（ADR 0007）

  /** 时间说到多细。这是 v2 唯一的可变结构（ADR 0004 §2）。 */
  readonly granularity: Granularity;
  /** time 档的起点。其余档为 null —— 粗档没有「时刻」。 */
  readonly startAt: Instant | null;
  /** time 档的终点。null = 没有明确时长（一个瞬间，或一场没写结束时间的会）。 */
  readonly endAt: Instant | null;
  /** 本地日期。day/period 档的唯一时间字段；time 档冗余存一份供日历定位。 */
  readonly dueDate: LocalDate | null;
  /** period 档的半天桶。 */
  readonly duePeriod: DuePeriod | null;

  /**
   * ADR 0006：这件事**占用**时间，还是只是一个**意图**。
   * B 阶段只建列、只回填历史日程；写入口在 C 阶段。
   */
  readonly blocksTime: boolean;

  readonly recurrence: Recurrence | null;
  readonly completedAt: Instant | null;
  readonly createdAt: Instant;
  readonly updatedAt: Instant;
}
```

**为什么不把 `dueDate` 和 `startAt` 合成一个**：`LocalDate` 不是 `Instant`。
「周五」这一整天没有对应时刻 —— 拿本地午夜代表它是伪造的，会让「今天的事在
00:00:01 就过期」（`isOverdue` 的注释记着这个坑）。粗档存日期，精档存时刻，
**由 `granularity` 决定读哪个**，而不是让一个字段兼任两件事。

### 2.2 迁移规则（schema v6）

```sql
CREATE TABLE items (
  id           TEXT PRIMARY KEY NOT NULL,
  list_id      TEXT NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  title        TEXT NOT NULL,
  notes        TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','done')),
  important    INTEGER NOT NULL DEFAULT 0 CHECK (important IN (0,1)),
  urgent       INTEGER NOT NULL DEFAULT 0 CHECK (urgent IN (0,1)),
  granularity  TEXT NOT NULL DEFAULT 'none'
                 CHECK (granularity IN ('none','day','period','time')),
  start_at     TEXT,
  end_at       TEXT,
  due_date     TEXT,
  due_period   TEXT CHECK (due_period IS NULL OR due_period IN ('morning','afternoon','evening')),
  blocks_time  INTEGER NOT NULL DEFAULT 0 CHECK (blocks_time IN (0,1)),
  recurrence   TEXT,
  completed_at TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
```

**任务 → 条目**

| 源 | granularity | start_at | end_at | due_date | due_period | blocks_time |
| --- | --- | --- | --- | --- | --- | --- |
| `duePrecisionOf = 'none'` | `none` | NULL | NULL | NULL | NULL | 0 |
| `'day'` | `day` | NULL | NULL | 原值 | NULL | 0 |
| `'period'` | `period` | NULL | NULL | 原值 | 原值 | 0 |
| `'time'` | `time` | `due_at` | NULL | 原值 | NULL | 0 |

`status` / `important` / `urgent` / `recurrence` / `completed_at` 原样搬。
**注意 `day`/`period` 档的 `start_at` 置 NULL** —— 旧 `due_at` 在这些档里存的是
伪造的本地午夜，搬过去就等于把伪造成真。

**日程 → 条目**

| 字段 | 值 |
| --- | --- |
| `granularity` | `'time'`（`all_day` 的日程也走 `time`；它有真实的起止时刻） |
| `start_at` / `end_at` | 原值 |
| `due_date` | `start_at` 的本地日期 |
| `due_period` | NULL |
| `status` | `'open'` |
| `important` / `urgent` | 0 / 0 |
| `blocks_time` | **1** |
| `recurrence` / `completed_at` | NULL |

**id 不重编。** 实测真实数据库：id 形如 `task_7b5c5cf5…` / `event_…` / `list_…`，
两类前缀天然不冲突，因此**不需要映射表**。这一点在写计划时是假设，现已用真实
数据核实。

### 2.3 日程回填 `blocks_time = 1` —— 以及它带来的一个必须做的适配

日程是**占用**（ADR 0006）：它占了你的那段时间，你只能围着它安排别的事。
所以回填 1 是对历史的正确描述。

但这会让 13 条日程立刻出现在四象限板的 **Q4（不重要不紧急）** —— 因为它们
`important = urgent = 0`。这不是「一个概念的胜利」，这是噪音：用户会以为
看板坏了。

**所以：四象限板只显示 `blocksTime = false` 的条目。**
这不是特例，是 ADR 0006 的直接推论 —— 看板回答「我现在该做什么」，
占用回答「我的时间被什么拿走了」，后者属于日历，不属于看板。

### 2.4 id 类型收敛

```ts
export type ItemId = Brand<string, 'ItemId'>;
/** @deprecated 过渡别名，让既有调用点继续编译；合并完成后删除。 */
export type TaskId = ItemId;
export type EventId = ItemId;
```

过渡别名是**故意**的：一次性把 `TaskId` 从 60+ 处删掉，会让 diff 大到没人能审。
别名让类型先统一，名字随后统一。

### 2.5 `UnitOfWork` 换一个仓库

```ts
export interface UnitOfWork {
  readonly lists: ListRepository;
  readonly items: ItemRepository;
  // tasks / events 在 v6 迁移后删除
}
```

`TaskService` 与 `EventService` **保留**，内部改为读写 `uow.items`：
一个表、两个用例门面。这是诚实的中间态 —— 编辑器合并（2.6）之前，
两个门面各自校验自己的规则（任务不能为空标题、日程结束必须晚于开始）。

### 2.6 编辑器

`EventEditor` 的字段是 `TaskDetailPanel` 的子集。合并方向：**以
`TaskDetailPanel` 为主**，补上 `endAt` 与 `granularity` 选择器，删掉 `EventEditor`。

这一步放在 B 的最后，因为它依赖前面所有部分稳定。

---

## 3. 备份与回滚（B0，不可省）

现状：代码里**没有任何自动备份**。用户目录里的 `.bak-*` 是手工建的。

迁移前必须：

1. 把 `todolist.db` 复制成 `todolist.db.pre-v6-{timestamp}`；
2. 迁移在**单个事务**里跑（`TransactionPort` 已存在，见 `sql-driver.ts:31`）；
3. 迁移后跑完整性断言：`items` 条数 == 旧 `tasks + events` 条数、每条能读出、
   每个 `list_id` 都指向存在的清单；
4. 断言失败 → 恢复备份 + 报错，**不进入应用**。

没有这四条，B 不许开工。

---

## 4. 验收（每一条都要能跑）

| 层级 | 检查 |
| --- | --- |
| 迁移 | 真实数据库副本上跑 v5 → v6，比对前后条数与逐条内容 |
| 单元 | `pnpm test` 全绿，且**新增行为都有测试** |
| 类型 | `pnpm typecheck` 0 错误 |
| 架构 | `pnpm deps:check` 0 违规 |
| 真实应用 | 装好的应用里截图，不是只看 dev server |
| 视觉 | 三皮肤 × 两主题，六组合逐张看 |
| 交互 | 点/键盘/拖拽/复选框，在真实应用里验 |
| 导入导出 | 旧备份文件（v1/v2/v3 格式）仍能导入 |

---

## 5. 明确不做（C 阶段）

- 区间的**写入口**（「这周」「下个月」「12/3–12/5」的选择器）
- 区间在日历上只计数、不画条
- 占用的写入口（`blocks_time` 只回填历史日程，不给用户开关）

B 建好列，C 才用得上。**B 结束时产品功能不变**，唯一的用户可见差异是
日程不再出现在四象限板的 Q4。
