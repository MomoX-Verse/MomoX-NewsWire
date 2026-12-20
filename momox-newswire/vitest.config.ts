import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    setupFiles: ['./tests/setup.mjs'],
    globals: false,
    clearMocks: true,
    restoreMocks: true,
  },
});
