import { defineConfig } from 'vitest/config';

/**
 * Tests for the host app.
 *
 * Only Node-side modules are tested here (`storage/`, `shell/version`); React
 * components are covered by `packages/features`/`packages/ui`. The default Node
 * environment is therefore enough — no jsdom, no React testing libraries.
 *
 * `apps/desktop` imports its workspace dependencies through their `exports`
 * (`./src/index.ts`); Vite resolves those directly, so no aliases are needed.
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
  },
});
