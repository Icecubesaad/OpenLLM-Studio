/** @type {import('tailwindcss').Config} */
import animate from 'tailwindcss-animate';

export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        // THE NOTARY'S LEDGER — neutral dark: ink ground, grey ink, one bright neutral fill.
        // Semantic names are preserved so existing classes migrate with the world.
        ink: {
          DEFAULT: '#F5F5F5',     // primary text on dark ground
          soft: '#D0D0D0',        // secondary text
          muted: '#9E9E9E',       // tertiary / metadata
          faint: '#8C8C8C',       // captions, hints (>=4.5:1 on dark surfaces)
          dim: '#8C8C8C',         // disabled
        },
        canvas: {
          DEFAULT: '#101010',     // ground
          raised: '#1A1A1A',      // sunken rails, side panels
          surface: '#232323',     // leaf: cards, panels, chat surface
          elevated: '#2E2E2E',    // hover / active leaf
          inset: '#0A0A0A',       // input wells
          hairline: '#363636',    // 1px rules
          'hairline-strong': '#4D4D4D',
        },
        coral: {
          DEFAULT: '#EDEDED',     // bright neutral: proof + primary actions only
          strong: '#D0D0D0',
          soft: '#FFFFFF',
          tint: 'rgba(255,255,255,0.09)',
          glow: 'rgba(255,255,255,0.06)',
        },
        signal: {
          DEFAULT: '#C6C6C6',     // verified / healthy
          soft: 'rgba(255,255,255,0.08)',
        },
        warning: {
          DEFAULT: '#D2D2D2',
          soft: 'rgba(255,255,255,0.08)',
        },
        accent: {
          'crail-tint': 'rgba(255,255,255,0.09)',
          DEFAULT: 'var(--canvas-elevated)',
          foreground: 'var(--ink)',
        },
        // shadcn/ui semantic tokens, mapped onto The Notary's Ledger palette
        // (defined in src/index.css). Kept alongside the native tokens above so
        // generated components inherit the existing design instead of a theme.
        background: 'var(--background)',
        foreground: 'var(--foreground)',
        border: 'var(--border)',
        input: 'var(--input)',
        ring: 'var(--hairline-strong)',
        primary: {
          DEFAULT: 'var(--primary)',
          foreground: 'var(--primary-foreground)',
        },
        secondary: {
          DEFAULT: 'var(--canvas-elevated)',
          foreground: 'var(--ink)',
        },
        destructive: {
          DEFAULT: 'var(--error)',
          foreground: 'var(--accent-ink)',
        },
        muted: {
          DEFAULT: 'var(--muted)',
          foreground: 'var(--muted-foreground)',
        },
        popover: {
          DEFAULT: 'var(--canvas-surface)',
          foreground: 'var(--ink)',
        },
        card: {
          DEFAULT: 'var(--card)',
          foreground: 'var(--card-foreground)',
        },
        // Legacy aliases — remapped to the new world, no removed classes.
        dark: {
          bg: '#101010',
          'bg-secondary': '#1A1A1A',
          surface: '#232323',
          'surface-hover': '#2E2E2E',
          border: '#363636',
          'border-light': '#4D4D4D',
          text: '#F5F5F5',
          'text-secondary': '#D0D0D0',
          'text-muted': '#9E9E9E',
          accent: '#EDEDED',
          'accent-hover': '#D0D0D0',
          'accent-light': '#FFFFFF',
          success: '#C6C6C6',
          'success-hover': '#A8A8A8',
          danger: '#F2F2F2',
          'danger-hover': '#D0D0D0',
          warning: '#D2D2D2',
        },
        crail: '#EDEDED',
        cloudy: '#9E9E9E',
        ledger: {
          rail: '#0A0A0A',
          text: '#F5F5F5',
          soft: '#9E9E9E',
        },
      },
      fontFamily: {
        // One workhorse humanist sans. Mono is reserved for hashes and code.
        sans: ['"Public Sans"', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'sans-serif'],
        display: ['"Public Sans"', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'Consolas', 'monospace'],
      },
      letterSpacing: {
        'display': '-0.02em',
        'display-tight': '-0.035em',
      },
      borderRadius: {
        // 8 / 12 / 16 — controls / panels / hero surfaces.
        'card': '12px',
        'cta': '8px',
        'hero': '16px',
      },
      boxShadow: {
        // Depth is a 1px rule. One flat, soft offset shadow is reserved for
        // genuine elevation (menus and overlays); no halos or inset highlights.
        'elevated': '0 6px 18px -10px rgba(0,0,0,0.55)',
      },
      transitionTimingFunction: {
        'editorial': 'cubic-bezier(0.22, 0.61, 0.36, 1)',
      },
      animation: {
        'spin-slow': 'spin 2s linear infinite',
        'rise-in': 'rise-in 0.32s cubic-bezier(0.22, 0.61, 0.36, 1) both',
        'fade-in-soft': 'fade-in-soft 0.45s ease-out both',
        'shimmer-bar': 'shimmer-bar 2s linear infinite',
        'tab-in': 'tab-in 150ms ease both',
      },
      keyframes: {
        'rise-in': {
          '0%':   { opacity: '0', transform: 'translateY(6px)' },
          '100%': { opacity: '1', transform: 'translateY(0)' },
        },
        'fade-in-soft': {
          '0%':   { opacity: '0' },
          '100%': { opacity: '1' },
        },
        'shimmer-bar': {
          '0%':   { backgroundPosition: '-200% 0' },
          '100%': { backgroundPosition: '200% 0' },
        },
        'tab-in': {
          '0%':   { opacity: '0', transform: 'translateX(8px)' },
          '100%': { opacity: '1', transform: 'translateX(0)' },
        },
      },
    },
  },
  plugins: [animate],
}