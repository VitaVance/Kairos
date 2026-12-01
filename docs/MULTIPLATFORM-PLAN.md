# 多平台落地计划：macOS / Linux / Android / iOS

> 依据：ADR 0001（Tauri 2 外壳，移动端留口）、ADR 0003（端口与迁移）、
> ADR 0008（一张表）。
>
> 状态基线：`9725cd2` / 0.5.1。811 个测试全绿。

---

## 0. 先说清楚：哪些已经能复用，哪些不能

| 层 | 行数 | 能否直接复用 | 依据 |
| --- | --- | --- | --- |
| `packages/core` | 2783 | **能**，零改动 | 只依赖 `temporal-polyfill`；depcruise 强制它不碰 React / 存储 / Tauri |
| `packages/adapters` | 2885 | **能**，新增一个驱动实现即可 | 仓储只对 `SqlDriver` 两方法编程（`sql-driver.ts:24`） |
| `packages/ui` | 2978 | **能**，一处例外 | 见 §0.1 |
| `packages/features` | 21425 | **能**，但有交互债 | 见 §0.2 |
| `apps/desktop/src` | 4844 | **不能** | 见 §0.3 |
| `apps/desktop/src-tauri/src` | 485 | **不能** | 见 §0.4 |

### 0.1 `packages/ui` 的唯一例外

`i18n/types.ts:38,49` 直接读写 `window.localStorage`。在 Tauri 五个平台上 localStorage 都在，所以**不是阻塞**；但它让 `@kairos/ui` 依赖 Web 存储，一旦将来要 React Native 就得改。现在不动，记录在案。

### 0.2 `packages/features` 的交互债（决定 Android / iOS 的工作量）

这些不是"样式没适配"，是**输入模态假设**：

| 现状 | 位置 | 触屏后果 |
| --- | --- | --- |
| 103 条 `:hover` 规则 | `features/src/**/*.css` | 触屏 hover 不触发或粘住 |
| 象限拖拽用 HTML5 `draggable` | `QuadrantRow.tsx:144` | 触屏完全不工作 |
| 无任何布局断点 | `calendar.css`、`app.css` 无 `@media (max-width)` | 360dp 宽的手机上 232px 侧栏 + 40px 轨道挤爆 |
| `.app-shell { height: 100vh }` | `app.css:21` | 移动端地址栏折叠时底下被裁 |
| 导出用 `<a download>` | `DataTransferPanel.tsx:353` | WKWebView / Android WebView 不可靠 |
| 快捷键是唯一入口的部分 | `Shell.tsx:463` 的 `g q` / `g m` / `mod+z` | 触屏没有等价入口 |

象限拖拽有键盘替代（`QuadrantRow.tsx` 的 `moveByArrow`），**没有触屏替代**。这是功能缺口，不是外观问题。

### 0.3 为什么 `apps/desktop/src` 不能复用

`shell/Shell.tsx` 是 813 行的外壳：侧栏、顶栏、八个视图分支、十一个浮层、光标日期、筛选状态、快捷键表全在里面。它同时：

- `import { autostartAvailable, ... } from './autostart'`（第 59 行）——**模块级** `const isTauri()`，没有注入点；
- `import { createListsApi } from '../composition'`（第 61 行）——直接依赖桌面组合根；
- 读 `import.meta.env.VITE_APP_VERSION`（第 69 行）——构建期注入，移动端构建不会给它。

也就是说：**外壳和宿主是焊死的**。这张表是整份计划的前提。

### 0.4 为什么 `src-tauri` 不能复用

`src/autostart.rs` 整个文件依赖 `winreg`，而 `Cargo.toml` 把 `winreg` 放在 `[target."cfg(windows)".dependencies]` 下。

**在 Linux 或 macOS 上 `cargo build` 会直接编译失败**——不是行为不对，是类型都解析不到。文件里一个 `cfg(` 都没有。

---

## 1. 第一步：把外壳下沉成 `packages/shell`

这一步**不新增任何平台**，但它决定后面四个平台是"各写 150 行组合根"还是"各写 800 行外壳"。

### 1.1 新增包

```
packages/shell/          # 新的 L4a 层
  src/
    AppShell.tsx         # 现在的 Shell.tsx 主体，去掉三处宿主耦合
    SideRail.tsx  TopBar.tsx  RailButton.tsx  icons.tsx
    ErrorBoundary.tsx  useReminders.ts  ThemeToggle.tsx
    version.ts
    host.ts              # HostCapabilities 等五个端口
    capabilities.ts      # 能力矩阵（见 §3.4）
```

`apps/desktop/src/App.tsx` 保留为**纯组合根**：构造 `HostCapabilities`，交给 `<AppShell>`。

### 1.2 要抽出来的五个端口

全部是接口，实现在各自的 `apps/*` 里。名字刻意和现有代码对齐，避免新概念。

```ts
// packages/shell/src/host.ts

/** 现在的 storage/index.ts + tauri-sql-driver.ts 合起来满足它。 */
export interface StoragePort {
  open(ids: IdGenerator): Promise<{ uow: UnitOfWork; mode: 'sqlite' | 'memory'; close(): Promise<void> }>;
}

/** 已有：features/src/reminders/Notifier.ts。原样搬。 */
export type { Notifier } from '@kairos/features';

/** 已有：features/src/update/update-check.ts 的 UpdateChecker。 */
export type { UpdateChecker } from '@kairos/features';

/**
 * 开机自启。**`null` 表示这个平台没有这个概念**（Android / iOS），
 * 设置页据此整行不渲染 —— 沿用今天的写法，见 Shell.tsx:760
 * 的 `autostart={autostartAvailable ? {...} : null}`。
 */
export interface AutostartPort {
  isEnabled(): Promise<boolean>;
  setEnabled(enabled: boolean): Promise<boolean>;
}

/** 应用生命周期。决定"关窗"是隐藏还是退出、进程会不会被系统回收。 */
export interface LifecyclePort {
  /** true = 关闭窗口只隐藏，提醒继续跑（桌面托盘模型）。 */
  readonly survivesClose: boolean;
  /** 宿主主动要求退出时的回调挂载点。 */
  onExitRequested(cb: () => void): () => void;
}

export interface HostCapabilities {
  readonly storage: StoragePort;
  readonly notifier: Notifier;
  readonly updates: UpdateChecker | null;
  readonly autostart: AutostartPort | null;
  readonly lifecycle: LifecyclePort;
  readonly appVersion: string;
  readonly updateEndpoint: string;
}
```

### 1.3 三处具体改动

| 现在 | 改成 |
| --- | --- |
| `Shell.tsx:59` 的 `import { autostartAvailable }` | 从 `props.host.autostart` 读，`null` 即整行不渲染 |
| `Shell.tsx:61` 的 `import { createListsApi }` | `createListsApi` 移进 `packages/shell`（它只依赖 `AppServices`，本来就是纯的） |
| `Shell.tsx:69` 的 `import.meta.env.VITE_APP_VERSION` | `props.host.appVersion` |

`version.ts` / `version.test.ts` 跟着搬进 `packages/shell`，因为 `vite.config.ts` 的 `resolveAppVersion` 是构建期校验，和运行时无关。

### 1.4 边界规则要一起加

`.dependency-cruiser.cjs` 现在**没有任何 tauri 相关规则**（已 grep 确认）。也就是说今天 `packages/features` 里 `import '@tauri-apps/api/core'` 不会被拦。加三条：

```js
{ name: 'shared-stack-has-no-host',
  comment: 'ui / features / shell 不知道宿主是谁 —— 这是同一套界面能跑五个平台的全部理由。',
  from: { path: '^packages/(ui|features|shell)' },
  to:   { path: '(@tauri-apps/|^apps/)' } },

{ name: 'shell-is-the-only-composition-point',
  from: { path: '^apps/' },
  to:   { path: '^packages/(adapters)' } },   // 只允许组合根与 adapters 相邻
```

第一条是这份计划里最便宜、收益最大的一行。**没有它，五个平台一定会各自漂。**

---

## 2. 平台落地：四个，按成本排序

### 2.1 macOS（最先）

| 项 | 现状 | 要做 |
| --- | --- | --- |
| 编译 | 被 `winreg` 卡住 | `autostart` 加 `#[cfg(windows)]`，另写 `autostart_macos.rs`（LaunchAgent plist） |
| SQLite | `tauri-plugin-sql` 官方支持 macOS ✓ | 无 |
| 通知 | `tauri-plugin-notification` ✓ | 无 |
| 托盘 | `tray-icon` feature 已开 | 菜单文案沿用 `set_tray_language` |
| 更新 | `tauri-plugin-updater` ✓ | 产物是 `.app.tar.gz`，不是 `.exe`；`latest.json` 的 `platforms` 要加 `darwin-aarch64` / `darwin-x86_64` |
| 签名 | 无 | 必须有 Apple Developer ID + notarization，否则 Gatekeeper 直接拦 |

**工作量最大的一块是签名，不是代码。** Apple Developer Program 的审核等待不在我们的控制内，先启动。

CI：`macos-latest` runner，加进 `release.yml` 的 matrix。`bundle.targets` 在 macOS 上会是 `["app", "dmg"]`——注意 `latest.json` 由 **第一项** 决定（这个坑已经在 Windows 上踩过，见 ADR 0001 与 PACKAGING §3），所以顺序要写 `["app", "dmg"]` 而不是反过来。

### 2.2 Linux / Ubuntu

| 项 | 风险 |
| --- | --- |
| 编译 | 同 macOS：`winreg` 卡住。自启改 XDG `~/.config/autostart/*.desktop` |
| 引擎 | **WebKitGTK，不是 Chromium**——CSS 支持面不一样，见 §2.3 |
| 托盘 | 托盘依赖 libappindicator；**原版 GNOME 默认没有**，需要用户装扩展 |
| 分发 | `.deb` / AppImage / Flatpak |

### 2.3 引擎下限：已经存在的三个隐患

五个平台四种引擎：WebView2（Chromium）、WKWebView（Safari）、WebKitGTK、Android System WebView（Chromium）。

已经写进代码、且**低于部分引擎下限**的特性：

| 特性 | 位置 | 最低引擎 | 现有后果 |
| --- | --- | --- | --- |
| `field-sizing: content` | `calendar.css:360` | Chrome 123 / Safari 17.4 / WebKitGTK 2.44 | Ubuntu 22.04（WebKitGTK 2.36）上备注框不再自动长高 |
| `color-mix()` | `tokens.css` 等多处 | Safari 16.2 / WebKitGTK 2.38 | 低于此值时**颜色声明整条失效**，退化为继承色 |
| `scrollbar-gutter: stable` | `app.css:41` | Safari 18.2 | 老 WKWebView 上被忽略，只影响滚动条出现时的位移 |

前两条是真实的降级，第三条是无害的 no-op。

**结论**：Linux 的支持下限必须写死为 **Ubuntu 24.04 / WebKitGTK ≥ 2.44**，或者走 Flatpak 自带运行时。不要试图支持 22.04——那会逼着把 `color-mix()` 全量降级成预计算色值，等于回退 THEMING.md 的整个设计。

### 2.4 Android

存储能直接工作（`tauri-plugin-sql` 官方支持 Android ✓）。真正的工作在交互层：

1. **布局断点**。八个视图零断点。最小可用：`< 720px` 时侧栏变成抽屉、轨道变底部标签栏、`100vh` 全部换 `100dvh`。
2. **触屏拖拽**。`QuadrantRow` 的 HTML5 拖放要加一条指针长按路径，复用已有的 `drag-verdict.ts` 判定（那个模块是纯函数，已经测过）。
3. **后台提醒**。`useReminders` 依赖进程常驻 + 30 秒 tick（`useReminders.ts:9`）。Android 会杀进程。需要 WorkManager / AlarmManager，走一个 Tauri 插件，由 `LifecyclePort.survivesClose = false` 触发不同策略。
4. **导出**。`<a download>` 换成系统分享面板。

`lifecycle.survivesClose = false` 这一个字段就能让 `AppShell` 关掉"关窗即隐藏"的分支——不需要在 UI 里散落 `if (isMobile)`。

### 2.5 iOS（最后，最贵）

| 项 | 状况 |
| --- | --- |
| SQLite | **`tauri-plugin-sql` 官方不支持 iOS**。写一个 `sqlite_execute` / `sqlite_query` 两个 Rust 命令（`rusqlite` bundled），实现同一个 `SqlDriver`。约 80 行 |
| 通知 | `tauri-plugin-notification` ✓，但**没有后台进程**：提醒必须提前排成 `UNUserNotificationCenter` 本地通知，不能靠 tick |
| 更新 | updater 不支持 iOS，App Store 负责 |
| 自启 | 不存在 |
| 托盘 | 不存在 |
| 安全区 | `viewport-fit=cover` + `env(safe-area-inset-*)`，目前一个都没有 |

那个 80 行的 Rust 命令就是"端口吸收平台差异"的样板：**`packages/adapters` 一行不改**，iOS 的差异止步于 `apps/ios`。

**风险要说在前面**：App Store 指南 4.2（Minimum Functionality）对"套壳网页"有明确拒绝先例。这个应用有本地数据库、系统通知、完整离线能力，够格；但第一次提审被问是常态，要留出时间。

---

## 3. 如何保证一致性：七道闸

这是这份计划真正的正文。**一致性不能靠纪律，要靠会失败的检查。**

### 3.1 单一模型（已有，不动）

`packages/core` 是唯一事实来源。任何平台不得新增字段、不得旁路服务层。depcruise 的 `core-is-pure` 已经在拦。

### 3.2 端口契约测试（已有，扩展）

现有样板：`adapters/test/items-contract.test.ts` 把**同一个测试体跑两遍**——内存版和真实 SQLite 版，断言每条语义一致（注释写得很清楚：不一致的话，同一份数据在浏览器和桌面会画出两张不同的日历）。

**扩展**：每一个 `HostCapabilities` 实现都要通过同一套 `host-contract.test.ts`：

- `Notifier`：同一个 `reminderKey` 只发一次（`selectUnannounced` 已实现，但要验平台实现没绕过）；
- `AutostartPort`：`set(true)` 之后 `isEnabled()` 为 true，`set(false)` 之后为 false；失败要返回实际状态而不是乐观值；
- `StoragePort`：`items-contract` 的完整套件。

这是**唯一能证明"五个平台行为一致"的机制**，其余六道都只是防止漂移。

### 3.3 机械边界（缺，见 §1.4）

`shared-stack-has-no-host` 一条规则，让"共享层不知道宿主"从约定变成 CI 失败。

### 3.4 能力矩阵作为数据

```ts
// packages/shell/src/capabilities.ts
export const CAPABILITIES = {
  windows: { sqlite: 'plugin', tray: true, autostart: 'registry', updates: 'updater', backgroundTick: true, pointer: 'fine', drag: 'html5' },
  macos:   { sqlite: 'plugin', tray: true, autostart: 'launchd',  updates: 'updater', backgroundTick: true, pointer: 'fine', drag: 'html5' },
  linux:   { sqlite: 'plugin', tray: 'optional', autostart: 'xdg', updates: 'updater', backgroundTick: true, pointer: 'fine', drag: 'html5' },
  android: { sqlite: 'plugin', tray: false, autostart: null,     updates: null,      backgroundTick: false, pointer: 'coarse', drag: 'none' },
  ios:     { sqlite: 'native-command', tray: false, autostart: null, updates: null, backgroundTick: false, pointer: 'coarse', drag: 'none' },
} as const;
```

两条测试：

1. `apps/` 下每个目录**必须**在表里有一项，且 `package.json` 的 platforms 声明与之相符；
2. `autostart: null` 的平台，`SettingsDialog` 不得渲染自启行（今天已按 `null` 做到了，这里只是把它钉住）。

UI 侧的统一规则：**能力为 `null` → 整块不渲染，绝不渲染一个按下去没反应的控件。** 这是现有代码已经在用的做法（`Shell.tsx:760`），把它变成强制。

### 3.5 数据文件即契约

五个平台写同一个 `kairos.db`、跑同一条 `migrations` 链。**平台 A 导出的备份，平台 B 必须能吃下。**

已有测试覆盖了这条路径（`items-migration.test.ts`、`export-import.test.ts`），补一条：把 `seedDemoData` 写入的库导出成 JSON，再导入空库，逐字段比对。这条一旦成立，跨平台"数据一致"就是结构性保证，不需要每个平台各验一遍。

### 3.6 视觉矩阵（现在靠人工，要自动化）

`docs/screenshots/{en,zh}/` 现在是人工截图。五个平台 × 三套皮肤 × 浅深 × 两语言 = 60 张，人工维护必然腐坏。

**做法**：用现有的 CDP harness（`ui-design/scripts/cdp.mjs` 那套，已经在用）跑 `pnpm dev` 的 Web 构建，按 5 组 viewport + UA 输出截图，与基线做像素差分。

**必须说清的局限**：这只能抓**布局漂移**，抓不到**引擎漂移**——Playwright 的 Chromium 不是 WebKitGTK，也不是 WKWebView。引擎差异只能靠 §3.7 和每个平台的一次真机冒烟。

### 3.7 引擎下限检查

一个脚本 `scripts/check-web-baseline.mjs`：扫 CSS/TS 源码里的特性清单（`field-sizing`、`color-mix`、`@starting-style`、`anchor-name`、`dvh`、`:has()` 等），与 `docs/BROWSER-BASELINE.md` 声明的最低版本比对。低于下限且**没有相邻的 `@supports` 兜底**就失败。

今天跑这个脚本会立刻抓到 `calendar.css:360` 的 `field-sizing` 和 `tokens.css` 的 `color-mix()`——这正是它该做的事。

### 3.8 顺带修掉的一个闸门漏洞

`scripts/verify.sh:17` 还在用 `--filter @todolist/desktop`，而这个包早就改名成 `@kairos/desktop` 了。`pnpm` 对不匹配的 filter 打印 `No projects matched` 并**返回 0**，所以：

```
bash scripts/verify.sh   →   "==> production web build"  →   ALL GREEN
```

生产构建**从来没跑过**，而脚本说全绿。CI 用的是正确的 filter（`ci.yml` 里是 `@kairos/desktop`），所以没被发现。这类"静默跳过"正是 §3 存在的理由，第一件事就该修。

---

## 4. 顺序与理由

| 阶段 | 内容 | 为什么排这里 |
| --- | --- | --- |
| **P0** | `packages/shell` 抽取 + 五端口 + depcruise 新规则 + 修 `verify.sh` | 不做这一步，后面四个平台是四份拷贝。**且它本身就有独立价值**：外壳逻辑终于可以被测试 |
| **P1** | macOS | 三个插件官方全支持（sql ✓ / notification ✓ / opener ✓），只差 `cfg` 与签名。投入产出比最高 |
| **P2** | Linux | 同属"桌面 + 同一套外壳"，与 P1 共用绝大部分改动。真正的门槛是引擎下限，不是代码量 |
| **P3** | Android | sql 能直接用，但布局断点 + 触屏拖拽 + 后台提醒是**新产品工作**，不是移植 |
| **P4** | iOS | sql 要自写、通知要重排、商店审核不可控。风险最高，放最后 |

P0 之后，P1 与 P2 可以并行（两个独立 runner，互不共享文件）。

---

## 5. 需要你决定的四件事

1. **移动端走 Tauri 2 mobile，还是 React Native？**
   建议 **Tauri 2 mobile**。理由：保持一套 `packages/shell`，一致性是结构性的；RN 意味着把 21425 行 features 重写一遍，那才是真正的一致性灾难。代价是 Tauri mobile 更年轻，且 App Store 对 WebView 应用有审查风险。

2. **Linux 的下限写死到 Ubuntu 24.04 可以接受吗？**
   这决定要不要为了 22.04 把 `color-mix()` 全量降级。建议不接受降级——那等于推翻 THEMING.md。

3. **iOS 的存储用自写 Rust 命令，还是等 `tauri-plugin-sql` 支持？**
   建议自写。80 行，端口吸收，不等上游。

4. **移动端是否要砍功能？**
   我的判断：手机上没有"托盘常驻"和"开机自启"，象限拖拽改长按，八个视图里 `multi-week` / `year` 在 360dp 上意义不大。**建议移动端只保留 quadrant / month / week / agenda 四个视图**，其余从 `capabilities` 派生隐藏。要不要砍，你定。

---

## 6. 现在就能开工的第一件事

```bash
# 1. 证明这道闸今天就是漏的
bash scripts/verify.sh          # 会打印 ALL GREEN，但生产构建没跑
```

修完它，再做 P0 的抽取。抽取的验收标准只有一条：**`apps/desktop` 里剩下的代码不再 import 任何 `@tauri-apps/*` 之外的东西，且 `packages/shell` 在 Node 里能渲染出外壳**（用现有的 `@testing-library/react`，`features` 已经在用）。
