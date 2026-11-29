import { defineConfig } from 'vitest/config';

// Keep the existing test deadlines while avoiding CPU contention between jsdom
// suites on the local acceptance workstation.
export default defineConfig({
  test: {
    maxWorkers: 2,
    fileParallelism: false,
  },
});
