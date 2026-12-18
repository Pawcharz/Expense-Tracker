import { defineConfig } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';

// Opt-in real-receipt eval: reads the REAL keys from .env.local and calls the
// real Gemini API. It never writes to Supabase. Run with `npm run eval`.
export default defineConfig({
  envPrefix: ['VITE_', 'EVAL_'],
  test: {
    include: ['tests/eval/**/*.eval.test.js'],
    testTimeout: 60 * 60 * 1000,
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: 'chromium' }],
    },
  },
});
