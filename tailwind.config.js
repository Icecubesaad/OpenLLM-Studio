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
        // Slate + sodium-amber. The whole app is dark; ink is only ever text.
        ink: {
          // Cream-tinted whites used as text on dark surfaces. NEVER use these
          // as a background — they're the warm-text counterpart to the cool
          // surface stack.
          DEFAULT: '#eef3f8',     // primary text on dark (warm white)
          soft: '#d6dfe9',        // secondary text
          muted: '#8d9cac',        // tertiary / metadata
          faint: '#627181',        // captions, hints
          dim: '#3e4a59',          // disabled
        },
        canvas: {
          // Warm-dark surface stack. Replaces the previous cool greys.
          DEFAULT: '#0b1118',    // app body floor — warm near-black
          raised: '#101820',     // sidebars, side nav
          surface: '#151e27',    // cards, panels, chat surface
          elevated: '#1c2733',   // hover / active surface
          inset: '#070b10',      // input wells, code-block bg
          hairline: 'rgba(214,228,243,0.07)',     // 1px dividers
          'hairline-strong': 'rgba(214,228,243,0.12)',
        },
        coral: {
          DEFAULT: '#f7a41d',     // signature accent — sodium amber
          strong: '#e0920f',
          soft: '#ffc15e',
          tint: 'rgba(247,164,29,0.12)',
          glow: 'rgba(247,164,29,0.22)',
        },
        // Legacy aliases — preserved so existing class names keep working
        dark: {
          bg: '#0b1118',
          'bg-secondary': '#101820',
          surface: '#151e27',
          'surface-hover': '#1c2733',
          border: 'rgba(214,228,243,0.10)',
          'border-light': 'rgba(214,228,243,0.16)',
          text: '#eef3f8',
          'text-secondary': '#8d9cac',
          'text-muted': '#627181',
          accent: '#f7a41d',
          'accent-hover': '#e0920f',
          'accent-light': '#ffc15e',
          success: '#5db872',
          'success-hover': '#4ea862',
          danger: '#c64545',
          'danger-hover': '#b03535',
          warning: '#d4a017',
        },
        crail: '#f7a41d',
        cloudy: '#8d9cac',
      },
      fontFamily: {
        sans: ['"IBM Plex Sans"', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'Roboto', 'sans-serif'],
        display: ['"Bricolage Grotesque Variable"', '"IBM Plex Sans"', 'sans-serif'],
        mono: ['"IBM Plex Mono"', '"JetBrains Mono"', '"Cascadia Code"', '"Fira Code"', 'Consolas', 'monospace'],
      },
      letterSpacing: {
        'display': '-0.03em',
        'display-tight': '-0.04em',
      },
      borderRadius: {
        // 8 / 12 / 16 — controls / panels / hero surfaces.
        'card': '12px',
        'cta': '8px',
        'hero': '16px',
      },
      boxShadow: {
        // Color-block first; shadows rare. These are deliberately subtle.
        'glow': '0 0 30px rgba(247,164,29, 0.20)',
        'glow-sm': '0 0 15px rgba(247,164,29, 0.18)',
        'lift': '0 1px 0 rgba(214,228,243,0.04) inset, 0 12px 32px -8px rgba(0,0,0,0.55)',
        'inner-soft': 'inset 0 1px 0 rgba(214,228,243,0.04)',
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