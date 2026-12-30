import { defineConfig } from 'vitest/config';

// Separate from `npm test` on purpose: the evaluation is slower, writes a local
// report, and is meant to be run as a deliberate regression check.
export default defineConfig({
  test: {
    include: ['evals/**/*.eval.ts'],
    environment: 'node',
  },
});
