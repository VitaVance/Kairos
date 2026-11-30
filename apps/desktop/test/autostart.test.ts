import { afterEach, describe, expect, it, vi } from 'vitest';
import { isAutostartEnabled, launchedAtLogin, setAutostartEnabled } from '../src/shell/autostart';

/**
 * 这层只做传输：判断全在 Rust（`src-tauri/src/autostart.rs`）。
 *
 * 所以这里**不**伪造一个「带 args 的 __TAURI_INTERNALS__」去测 argv 解析——
 * 那种测试证明不了任何真实行为（Tauri 2 的 webview 里根本没有 args 字段）。
 * 测的是真正属于这一层的东西：
 *   1. 浏览器环境（无 Tauri）不发 IPC，直接返回安全默认值；
 *   2. Tauri 环境把命令名和参数如实传下去；
 *   3. 读失败不抛给 UI，写失败**要**抛（上层要据此提示用户）。
 *
 * 命令名字符串在这里是字面量，和 Rust 的 `#[tauri::command]` 名称对应——
 * 拼错了只有真机才炸，所以下面逐条断言，改 Rust 名字时这里会红。
 */

/** 把 `@tauri-apps/api/core` 的 invoke 换成可观察的假货。 */
function stubInvoke(impl: (cmd: string, args?: unknown) => Promise<unknown>) {
  const invoke = vi.fn(impl);
  vi.doMock('@tauri-apps/api/core', () => ({ invoke }));
  return invoke;
}

/** 装/卸 Tauri 桥。模块内的 `isTauri()` 读的是 window 上的字段。 */
function setTauri(on: boolean) {
  if (on) (globalThis as { window?: unknown }).window = { __TAURI_INTERNALS__: {} };
  else (globalThis as { window?: unknown }).window = {};
}

afterEach(() => {
  vi.resetModules();
  vi.doUnmock('@tauri-apps/api/core');
  delete (globalThis as { window?: unknown }).window;
});

describe('autostart bridge', () => {
  it('does not touch IPC in a plain browser', async () => {
    setTauri(false);
    const invoke = stubInvoke(async () => {
      throw new Error('should not be called');
    });
    const mod = await import('../src/shell/autostart');
    expect(await mod.isAutostartEnabled()).toBe(false);
    expect(await mod.setAutostartEnabled(true)).toBe(false);
    expect(await mod.launchedAtLogin()).toBe(false);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('reads through the autostart_enabled command', async () => {
    setTauri(true);
    const invoke = stubInvoke(async (cmd) => {
      expect(cmd).toBe('autostart_enabled');
      return true;
    });
    const mod = await import('../src/shell/autostart');
    expect(await mod.isAutostartEnabled()).toBe(true);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it('writes through set_autostart with the desired flag', async () => {
    setTauri(true);
    stubInvoke(async (cmd, args) => {
      expect(cmd).toBe('set_autostart');
      expect(args).toEqual({ enabled: true });
      return true;
    });
    const mod = await import('../src/shell/autostart');
    expect(await mod.setAutostartEnabled(true)).toBe(true);
  });

  it('propagates a write failure so the settings row can explain it', async () => {
    setTauri(true);
    stubInvoke(async () => {
      throw new Error('拒绝访问');
    });
    const mod = await import('../src/shell/autostart');
    // 写失败必须冒泡——上层要据此把开关弹回并显示原因。
    await expect(mod.setAutostartEnabled(true)).rejects.toThrow('拒绝访问');
  });

  it('swallows a read failure and reports "off"', async () => {
    setTauri(true);
    stubInvoke(async () => {
      throw new Error('读取失败');
    });
    const mod = await import('../src/shell/autostart');
    // 读失败不该让设置面板崩掉；显示「关」是一个用户可以操作的状态。
    await expect(mod.isAutostartEnabled()).resolves.toBe(false);
  });

  it('asks Rust whether this is a login launch', async () => {
    setTauri(true);
    const invoke = stubInvoke(async (cmd) => {
      expect(cmd).toBe('launched_at_login');
      return true;
    });
    const mod = await import('../src/shell/autostart');
    expect(await mod.launchedAtLogin()).toBe(true);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  // 直接引用具名导出，确保它们真的是 async 函数（而不是被改成同步返回值
  // 却仍能通过上面的 await 断言）。
  it('exposes async functions', () => {
    expect(isAutostartEnabled()).toBeInstanceOf(Promise);
    expect(setAutostartEnabled(false)).toBeInstanceOf(Promise);
    expect(launchedAtLogin()).toBeInstanceOf(Promise);
  });
});
