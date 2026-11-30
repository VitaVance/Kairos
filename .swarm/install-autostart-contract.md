# 安装与自启动：契约

三件事共用 `tauri.conf.json` + `Cargo.lock` + 同一次构建 → 严格串行，不并行。

## 1. 安装路径

`installMode: "currentUser"` 让 NSIS 走 `$LOCALAPPDATA\${PRODUCTNAME}`，即
C 盘用户目录。改 `"perMachine"` → `$PROGRAMFILES64\Kairos`。

**不能靠 ini 配置静默安装的目录**：`/D=` 必须是命令行最后一个参数且不带引号，
否则被忽略——上次装到 C 盘就是这个。改用 `installMode` 而非 `/D`。

代价：perMachine 写 HKLM，必须**提权**。静默安装 `sudo` 才行。

## 2. 开始菜单

`perMachine` 时 NSIS 把快捷方式写进**公共**开始菜单
`%ProgramData%\Microsoft\Windows\Start Menu\Programs\Kairos.lnk`。
currentUser 时写进用户开始菜单。NSIS 默认就建，无需额外配置——
只要别再把 `SetShellVarContext` 搞成 current。

## 3. 开机自启动

用 **`tauri-plugin-autostart` 2.x**（`AutoLaunchBuilder`），Windows 落
`HKCU\...\Run`。理由：跨平台、由插件维护注册表细节、有对应的 JS 包。

**关掉 `--hidden` 之外的坑**：插件在 `Run` 里写入
`"<exe>" --autostart`（`args` 决定）。启动时判断是否带这个参数，
带则**不显示主窗口**（配合托盘，符合本地优先应用的预期）。

设置项：
- 值存 **localStorage** `kairos.autostart`（和 theme/palette 同一种持久化，
  不进 SQLite——它是本机偏好，不是业务数据）。
- 启动时 `isEnabled()` 回填开关；用户切换时 `enable()`/`disable()`。
- **浏览器开发模式无 Tauri**：整段跳过，开关显示为不可用并附一句说明。

## 4. 边界

- 不改 `identifier`、`productName`、`upgradeCode`。
- 不动 SQLite / 业务层。
- 新增依赖：`tauri-plugin-autostart = "2"` + `@tauri-apps/plugin-autostart`。
- capabilities 加 `autostart:default`。
