import type { Config } from 'tailwindcss'

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        canvas: 'var(--canvas)',
        panel: 'var(--panel)',
        surface: 'var(--surface)',
        execution: 'var(--execution)',
      },
    },
  },
} satisfies Config
