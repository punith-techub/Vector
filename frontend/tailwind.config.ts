import type { Config } from 'tailwindcss'

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  // The AI renderer documents citation syntax, which Tailwind parses as an arbitrary property.
  blocklist: ['[file:line]'],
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
