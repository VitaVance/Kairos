import { afterEach, describe, expect, it } from 'vitest';
import { AUTOSTART_ARG, launchedAtLogin } from '../src/shell/autostart';

/**
 * `launchedAtLogin` 是唯一有判断的分支：从进程 argv 里认 `--autostart`。
 * 其余函数都直接转发给插件，测它们只会测到我们的 mock。
 *
 * 这里锁住两件事：
 * 1. 参数名与 Rust 侧 `AUTOSTART_ARG` 一致（字符串字面量，故意重复一次）；
 * 2. 浏览器环境（没有 __TAURI_INTERNALS__）不会抛错、返回 false。
 *
 * 测试跑在 node 环境（没有 window），所以用一个可控的 window 替身驱动，
 * 而不是把整个测试环境换成 jsdom —— 只为读一个字段不值得。
 */
describe('launchedAtLogin', () => {
  afterEach(() => {
    delete (globalThis as { window?: unknown }).window;
  });

  /** 装上替身 window；传入 undefined 表示「纯浏览器，没有 Tauri 桥」。 */
  function withWindow(internals: unknown) {
    (globalThis as { window?: unknown }).window =
      internals === undefined ? {} : { __TAURI_INTERNALS__: internals };
  }

  it('uses the same flag the Rust side writes', () => {
    expect(AUTOSTART_ARG).toBe('--autostart');
  });

  it('is true when the process argv carries the flag', () => {
    withWindow({ args: ['kairos.exe', '--autostart'] });
    expect(launchedAtLogin()).toBe(true);
  });

  it('is false for a normal launch', () => {
    withWindow({ args: ['kairos.exe'] });
    expect(launchedAtLogin()).toBe(false);
  });

  it('is false in a plain browser, without throwing', () => {
    withWindow(undefined);
    expect(launchedAtLogin()).toBe(false);
  });

  it('is false with no window at all (node/SSR)', () => {
    expect(launchedAtLogin()).toBe(false);
  });

  it('does not match a longer flag that merely contains the token', () => {
    // `--autostart-delay=5` *contains* `--autostart` as a substring. Exact
    // element match must reject it; a `some(a => a.includes(...))` slip would
    // wrongly start the app hidden.
    withWindow({ args: ['kairos.exe', '--autostart-delay=5'] });
    expect(launchedAtLogin()).toBe(false);
  });
});
