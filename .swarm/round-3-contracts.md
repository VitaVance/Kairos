# 第三轮：交给并发节点的契约

所有节点开工前读这份。**跨模块的边界先定死，否则并发会各写一套。**

## 1. 全天日程 == `blocksTime: true` + `granularity: 'day'`

已证实的缺陷：在装好的 0.3.0 上新建一条「全天」日程，库里存成
`granularity='time', start_at=00:00, end_at=次日00:00`，日程视图显示
`0:00 - 0:00 全天验证用`。根因是 `eventToItemInput()` 把所有日程都写成
`granularity: 'time'`，而 `itemToEntry()` 只认 `time` 档，于是「全天」
这个用户可见的布尔值在存储里根本没有位置。

**定案**（不要另起炉灶）：

| 用户概念 | 存储 | 读回 |
|---|---|---|
| 几点开始的日程 | `blocksTime:1, granularity:'time', start_at, end_at` | `allDay:false`，时间轴块 |
| 全天日程 | `blocksTime:1, granularity:'day', due_date, start_at:NULL, end_at:NULL` | `allDay:true`，全天条 |

- `eventFromItem` 的 `allDay` 已经是 `item.granularity !== 'time'`，不用改。
- `itemToEntry` 的 `day` 分支已经产出 `allDay:true` + 当日整段，不用改。
- 要改的只有写入侧：`eventToItemInput()` / `EventService.update()`
  —— 当 `input.allDay` 为真时写 `day` 档，并把 startAt/endAt 折成 due_date。
- `endAt` 排他边界保持：全天日程的 due_date = 开始那天。
- **不做**多天全天日程（那是 C 阶段「区间」的事）。单天全天即可。

## 2. 跨天条目按「占用的每一天」分桶

`packages/features/src/calendar/time-math.ts` 已经有
`entryDaySpan()` / `eachOccupiedDay()`，MonthView 已接。其余四个视图
（WeekView / DayView / MultiDayView / MultiWeekView）**复用这两个函数**，
不要再写一份日期算术。

- `endAt` 排他：`entryDaySpan` 内部已减 1ms。
- 非首日渲染成「续段」：`Chip` 已有 `continuation` 属性（去左侧色条、
  方角）。时间标签只在首日显示。
- 月视图已改好，作为参照实现。

## 3. 同一 (list, title, rule) 只允许一条 open 副本

`repairRunawayRecurrences` 现在只把单条任务的日期往回拉，且是一次性的
（marker 已写入就不再跑）。真库里有 3 条「每周五：复盘一周」的 2027 副本。

- 新增去重：按 `(listId, title, recurrence)` 分组，组内多条 open 时保留
  **日期最早**的一条，其余删除。
- 一次性 marker 要么去掉，要么改成每次启动都跑（去重本身是幂等的）。
- 删数据前必须能回滚：日志里列出被删的 id + 标题。**真库由编排者处理，
  节点只改代码与测试。**

## 4. 一个输入框只有一个加号

已修。回归时不要往回加 `leadingIcon`。提交按钮**永不 disabled**。

## 边界与禁改

- `packages/core/src/shared/date.ts`、`temporal-runtime.ts`：**只读**。
  日期算术全部走它们，不要在视图里另写。
- `packages/ui/src/styles.css` 的 `.tl-chip--cont` 已存在，可复用，不要重写。
- 不许新增依赖。
