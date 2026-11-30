# 全局坑位板（只追加，所有节点可读）

写这条文件的原因：上一轮我因为没记坑，同一个错误犯了两次。
每条都是**实测**过的，不是推测。

## 构建与验证

- 测试要在**包目录内**跑：`cd packages/features && pnpm test`。
  仓库根的 `pnpm vitest` / `npx vitest` 找不到命令。
- 全仓库：`pnpm test`（递归）、`pnpm typecheck`（递归）、`pnpm deps:check`。
- Windows / Git Bash。`sed -i` 会误伤同文件里值相同的其他行 ——
  改值必须先 `grep -n` 定位到具体行号再 `sed -i '行号s/.../.../'`。

## 领域层

- `duePrecisionOf` 读的是 `dueDate` / `allDay` / `duePeriod` **三者组合**，
  不是单独哪一项。测试 fixture 少设一个字段，测的就不是你以为的那个档。
- `isOverdue` / `urgencyOf` 对每种精度用不同的边界：
  day → `endOfDay`，period → `endOfPeriod`，time → `dueAt`。
  自己另算一套必然对不上。
- `LocalDate` 不是 `Instant`。「某天」没有对应时刻，拿本地午夜代表它是伪造的。

## 样式

- CSS 特异性相同时**后写的赢**。`.lad.is-late` 与 `.lad--time.is-late`
  都是两段类，顺序错了会把反白档的 `color` 掀掉 —— 已踩。
- 字号 11–12px 时 `line-height: 1` 会裁掉中文字形上下各约 2px。用 1.35。
- 浅色皮肤下 tertiary 在 `--tl-surface-subtle` 上只有 4.26–4.46，**不够 4.5**。
- 深底上的「静音」靠 `opacity`。实测 0.72 → 3.94、0.82 → 4.37，都要 ≥0.9 才过 4.5。

## 布局

- `.qz-grid` 基础规则有 `flex: 1`，父级是定高 flex 列——
  所以子元素上的 `height: auto` **会被忽略**。要让高度跟着内容走必须 `flex: none`。
- 单列断点 1024。880 时两列各 275px，行里的固定宽度部分就占掉 238px。

## CDP 验证（驱动真实应用截图）

- 用 `http://localhost:5173`，**不是** `127.0.0.1`（Vite 绑 IPv6）。
- 必须 `Emulation.setFocusEmulationEnabled({enabled:true})`，否则所有
  焦点相关结论都是假的。
- 设 `input.value` 不会更新 React state，要用 `Input.insertText`。
- `.focus()` 才会触发 React 的 `onFocus`；`dispatchEvent(new FocusEvent('focus'))` 不会。
- 皮肤开关是 `<html data-palette>` + `data-theme`，直接改 attribute 最快。
- 四象限板在 `view === 'quadrant' && !taskListMode`；侧栏「全部」只是过滤，
  不会切到扁平清单 —— 要点最左侧 rail 的「任务」图标。

## 数据

- 真实数据库：`C:\Users\EDY\AppData\Roaming\app.todolist.local\todolist.db`
- 18 任务 + 13 日程；**13 条日程里跨天的 0 条**，最长 1.5 小时。
- id 形如 `task_<uuid>` / `event_<uuid>` / `list_<uuid>`，两类前缀天然不冲突。

## 第三轮追加（2026-11-30）

- **`python` 在这台机器上是 WindowsApps 占位符**，退出码 49、不执行任何代码。用 `node -e` 改文件。
- **CDP 键盘事件必须带 `text`**：`Input.dispatchKeyEvent` 只发 `rawKeyDown` 不会合成
  「按下按钮」的默认行为，会把好的按钮判成坏的。Enter 的 text 是 `String.fromCharCode(13)`。
- **对比度不能用正则解析颜色**：三套皮肤大量用 `oklab` / `color-mix`，
  `getComputedStyle().backgroundColor` 返回 `oklab(...)`，正则拿到 null → NaN → 假通过。
  用 1×1 canvas：`ctx.fillStyle = css; ctx.getImageData()` 拿真实 RGBA。
- **断言 `undefined < 3` 是 false**：皮肤循环跑在没有按钮的页面上会静默通过。
  先断言元素存在，再断言数值。
- **真库 ≠ dev server 的数据**：dev 是内存库、每次按今天重播种子；打包版读
  `%APPDATA%/app.todolist.local/todolist.db`。日期类判断必须注明是哪一份。

## 第三轮追加 2

- **断言「渲染没崩」是假测试**。第一版跨天视图校验只查 `[role=alert]` 数量，
  而真正的缺陷是「第二天那一格空了」—— 它不报错。要断言的是
  「同一条目在两天都能被选中」，用具体 DOM 查询。
- **导航辅助函数会悄悄翻过头**。`advanceTo` 循环点「下一」直到标题含
  「12月」，结果停在 12/28。先点「今天」归位，再按精确的标题断言。
- **CDP 里 JS 字符串要防 shell 转义**。`node -e \"...\${x}...\"` 会被 bash
  先吃掉一层；用 Write 工具写脚本、或直接 Edit 文件，别在 shell 里拼模板字符串。
- **`uow.tasks` 在 v6 后是迁移源**。测试若往 `uow.tasks` 播种、而服务读
  `items`，测试会「全绿」却什么都没验。播种必须走服务 API。
- **「补跨天」要逐个视图点名，不能靠「有哪些视图」推断**。第三轮补了
  Month/Week/Day/MultiDay/MultiWeek 五个，漏了 TimelineView 和 YearView
  两个 —— 因为它们既不画块也不画格，容易在清单外。跨天问题是「每个
  视图各有一份分桶」，补的时候按视图数一遍，别按「日历格」数。
- **CDP 里数 `.cal-dialog` 判断「对话框开了没」是假测试**。新建日程的
  `<dialog>` 一直挂在 DOM 里（`open=false`），只数元素个数永远 ≥1。
  要读元素自己的 `open` 属性。
- **`role=alert` 也可能藏着不显示的**。未展开的表单会把校验文案留在
  DOM 里（`offsetParent===null`）。回归脚本判「有没有错误」必须先过滤
  可见性，否则每个视图都被自己的隐藏文案判成失败。
- **点得开 ≠ 有回调**。TimelineView 的块带 `:hover` 变色却没接
  `onOpenEntry`，看起来能点、点了没反应。视觉反馈必须有对应行为，
  否则比不给反馈更糟。回归时对「带 hover 的可点元素」逐个验行为。
