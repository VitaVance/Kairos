//! 开机自启动：一条 `HKCU\...\Run` 值。
//!
//! 为什么不用 `tauri-plugin-autostart`：它的底层 `auto-launch` 在 Windows 上
//! 用 `WindowsEnableMode::Dynamic` —— 先写 HKLM，没权限才回落 HKCU，而插件
//! 不暴露 `set_windows_enable_mode`，我们改不了。装到 `C:\Program Files`
//! 之后，只要用户曾以管理员身份勾过一次，值就落进 HKLM；此后普通权限下
//! `disable()` 删不掉它，开关会静默弹回。另一个坑是它拼 Run 值时**不给路径
//! 加引号**，`C:\Program Files\Kairos\kairos.exe` 会被 `CreateProcess` 拆错。
//!
//! 自己写反而更可控：只碰 HKCU、路径加引号、失败能回报给前端。

use tauri::{AppHandle, Manager};
use winreg::enums::{HKEY_CURRENT_USER, KEY_READ, KEY_WRITE};
use winreg::RegKey;

/// 与前端 `AUTOSTART_ARG`（`src/shell/autostart.ts`）一致。
pub const AUTOSTART_ARG: &str = "--autostart";

/// `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`
const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
/// 值名。沿用产品名，方便用户在 msconfig / 任务管理器里认出来。
const VALUE_NAME: &str = "Kairos";

fn run_key(write: bool) -> Result<RegKey, String> {
    let flags = if write { KEY_READ | KEY_WRITE } else { KEY_READ };
    RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey_with_flags(RUN_KEY, flags)
        .map_err(|e| format!("打开 Run 键失败：{e}"))
}

/// 可执行文件路径 + 参数，**路径加引号**。
///
/// 不加引号时 `C:\Program Files\Kairos\kairos.exe --autostart` 会被
/// `CreateProcess` 按空格切开，得到一个不存在的 `C:\Program`。
fn command_line() -> Result<String, String> {
    let exe = std::env::current_exe().map_err(|e| format!("取可执行文件路径失败：{e}"))?;
    let exe = exe
        .to_str()
        .ok_or_else(|| "可执行文件路径含非 UTF-8 字符".to_string())?;
    Ok(format!("\"{exe}\" {AUTOSTART_ARG}"))
}

/// 当前是否已注册开机自启动。
///
/// 只认**我们自己写的那条值**：值存在且指向当前 exe 才算开。用户手动改过、
/// 或指向旧安装目录的残留值，都按「关」处理 —— 这样开关显示的就是它真正
/// 会做的事情。
#[tauri::command]
pub fn autostart_enabled() -> Result<bool, String> {
    let key = run_key(false)?;
    match key.get_value::<String, _>(VALUE_NAME) {
        Ok(value) => {
            let expected = command_line()?;
            Ok(value == expected)
        }
        // 值不存在 → 没开。这是正常状态，不是错误。
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(format!("读取 Run 值失败：{e}")),
    }
}

/// 开或关。返回落盘后的真实状态 —— 调用方据此回填 UI，不要自己假设。
#[tauri::command]
pub fn set_autostart(app: AppHandle, enabled: bool) -> Result<bool, String> {
    let key = run_key(true)?;
    if enabled {
        key.set_value(VALUE_NAME, &command_line()?)
            .map_err(|e| format!("写入 Run 值失败：{e}"))?;
    } else {
        match key.delete_value(VALUE_NAME) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(format!("删除 Run 值失败：{e}")),
        }
    }
    // 重新读一次，而不是假设写成功了。
    let _ = app;
    autostart_enabled()
}

/// 卸载时清掉这条值。
///
/// NSIS 的 `installerHooks` 会调用（见 `windows/nsis-hooks.nsh`）。不清理的话，
/// 卸完程序注册表还指着已删除的 exe，下次登录 Windows 会尝试启动一个不存在
/// 的文件。这里做成独立命令而不是只写在 nsh 里，是为了让「清理」与「写入」
/// 共用同一个值名，改一处就两边都对。
#[tauri::command]
pub fn clear_autostart() -> Result<(), String> {
    let key = run_key(true)?;
    match key.delete_value(VALUE_NAME) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("删除 Run 值失败：{e}")),
    }
}

/// 本次进程是不是由登录项启动的（argv 带 `--autostart`）。
///
/// 前端曾经想读 `__TAURI_INTERNALS__.args`，但 Tauri 2 不注入那个字段，
/// 那段是死代码。argv 只在主进程拿得到，所以判断放在这里，经命令暴露出去。
#[tauri::command]
pub fn launched_at_login() -> bool {
    std::env::args().any(|a| a == AUTOSTART_ARG)
}

/// 启动早期就把窗口藏起来，供 `lib.rs` 的 setup 调用。
///
/// 放在 Rust 而不是等前端，是因为前端要等 webview 起来才知道 —— 那之前
/// 窗口已经画了一帧。要彻底不闪，还得在 `tauri.conf.json` 里设
/// `visible: false`，再由这里在非登录启动时显示。
pub fn hide_if_login_launch(app: &AppHandle) {
    if std::env::args().any(|a| a == AUTOSTART_ARG) {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.hide();
        }
    } else if let Some(window) = app.get_webview_window("main") {
        // 配置里 visible=false，正常启动时补一次 show。
        let _ = window.show();
    }
}
