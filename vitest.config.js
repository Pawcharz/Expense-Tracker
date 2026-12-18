import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { playwright } from '@vitest/browser-playwright';

// Unit and browser tests read env vars from tests/env/.env.test (fake values only),
// never from .env.local, so they cannot reach the real Gemini or Supabase.
// The real-receipt eval (tests/eval) has its own config: vitest.eval.config.js.
const shared = {
  envDir: './tests/env',
};

export default defineConfig({
  test: {
    projects: [
      {
        ...shared,
        test: {
          name: 'unit',
          environment: 'node',
          include: ['tests/unit/**/*.test.{js,jsx}'],
        },
      },
      {
        ...shared,
        plugins: [react()],
        optimizeDeps: {
          include: ['react', 'react-dom', 'react-dom/client', 'react-router-dom', 'lucide-react', '@testing-library/react', '@testing-library/user-event'],
        },
        test: {
          name: 'browser',
          include: ['tests/browser/**/*.test.{js,jsx}'],
          browser: {
            enabled: true,
            headless: true,
            provider: playwright(),
            instances: [{ browser: 'chromium' }],
            viewport: { width: 412, height: 915 },
          },
        },
      },
    ],
  },
});
