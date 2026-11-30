# B 阶段剩余工作面

## 已落地（不可逆部分完成）
- ADR 0008 契约
- core: `Item` 类型 + `itemFromTask` / `itemFromEvent` / `taskFromItem` 迁移规则
- adapters: schema v6 + 真实数据验证（31/31 搬对）
- desktop: B0 备份/回滚/完整性断言
- adapters: `SqliteItemRepository` + 内存版 + 跨适配器契约测试（32 条）

## 还没做
**切调用点**：`TaskService` / `EventService` / `ImportService` / `CalendarService`
共 54 处 `uow.tasks` / `uow.events`，改为 `uow.items`。然后删掉 `TaskRepository`
`EventRepository` 与两个旧仓库实现。

## 为什么不做双写
双写要么散在 20 个写入点（每个用例背一个易漏的仪式），要么塞进适配器
（适配器同时知道两张表，越界）。两条都不如「一次切完、删掉旧路」干净。
切换期间 `items` 已经是迁移产物的真相来源，旧表只读不写即可。

## 风险
- `TaskService` 的 recurrence / `schedule()` 语义依赖 `dueAt`，需经 `taskFromItem`
- `CalendarService.entriesBetween` 已经产出统一 `CalendarEntry`，改动小
- 导入导出格式是**对用户承诺**，BACKUP_VERSION 不能因内部重构而变

## 验收
真实数据库副本上跑完整应用路径（建/改/删/完成/读日历），比对无回归。
