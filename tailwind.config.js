/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        // Anthropic-spirited warm-dark theme. The whole app is dark; cream
        // is only used as ink (text) on dark, never as a surface.
        ink: {
          // Cream-tinted whites used as text on dark surfaces. NEVER use these
          // as a background — they're the warm-text counterpart to the cool
          // surface stack.
          DEFAULT: '#faf9f5',     // primary text on dark (warm white)
          soft: '#e8e4dc',        // secondary text
          muted: '#a09d96',        // tertiary / metadata
          faint: '#6c6a64',        // captions, hints
          dim: '#4a4844',          // disabled
        },
        canvas: {
          // Warm-dark surface stack. Replaces the previous cool greys.
          DEFAULT: '#141413',    // app body floor — warm near-black
          raised: '#1a1a18',     // sidebars, side nav
          surface: '#1f1e1b',    // cards, panels, chat surface
          elevated: '#252320',   // hover / active surface
          inset: '#0e0e0d',      // input wells, code-block bg
          hairline: 'rgba(250,249,245,0.07)',     // 1px dividers
          'hairline-strong': 'rgba(250,249,245,0.12)',
        },
        coral: {
          DEFAULT: '#C15F3C',     // signature accent (kept exactly as before)
          strong: '#A84E2F',
          soft: '#D47A5A',
          tint: 'rgba(193,95,60,0.12)',
          glow: 'rgba(193,95,60,0.22)',
        },
        // Legacy aliases — preserved so existing class names keep working
        dark: {
          bg: '#141413',
          'bg-secondary': '#1a1a18',
          surface: '#1f1e1b',
          'surface-hover': '#252320',
          border: 'rgba(250,249,245,0.10)',
          'border-light': 'rgba(250,249,245,0.16)',
          text: '#faf9f5',
          'text-secondary': '#a09d96',
          'text-muted': '#6c6a64',
          accent: '#C15F3C',
          'accent-hover': '#A84E2F',
          'accent-light': '#D47A5A',
          success: '#5db872',
          'success-hover': '#4ea862',
          danger: '#c64545',
          'danger-hover': '#b03535',
          warning: '#d4a017',
        },
        crail: '#C15F3C',
        cloudy: '#a09d96',
      },
      fontFamily: {
        sans: ['Inter', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'Roboto', 'sans-serif'],
        display: ['"EB Garamond"', '"Cormorant Garamond"', '"Tiempos Headline"', 'Garamond', '"Times New Roman"', 'serif'],
        mono: ['"JetBrains Mono"', '"Cascadia Code"', '"Fira Code"', 'Consolas', 'monospace'],
      },
      letterSpacing: {
        'display': '-0.02em',
        'display-tight': '-0.035em',
      },
      borderRadius: {
        // Anthropic radius scale: 8 / 12 / 16. Existing classes (rounded-xl etc.) keep working.
        'card': '12px',
        'cta': '8px',
        'hero': '16px',
      },
      boxShadow: {
        // Color-block first; shadows rare. These are deliberately subtle.
        'glow': '0 0 30px rgba(193, 95, 60, 0.20)',
        'glow-sm': '0 0 15px rgba(193, 95, 60, 0.18)',
        'lift': '0 1px 0 rgba(250,249,245,0.04) inset, 0 12px 32px -8px rgba(0,0,0,0.55)',
        'inner-soft': 'inset 0 1px 0 rgba(250,249,245,0.04)',
      },
      backdropBlur: {
        'xs': '2px',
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
  plugins: [],
}