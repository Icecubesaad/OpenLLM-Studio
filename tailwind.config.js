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
        // THE NOTARY'S LEDGER — warm grey paper, ink, one oxblood signal.
        // Semantic names are preserved so existing classes migrate with the world.
        ink: {
          DEFAULT: '#1B1A17',     // primary text on paper
          soft: '#4A463E',        // secondary text
          muted: '#6E685D',        // tertiary / metadata
          faint: '#8A8275',        // captions, hints
          dim: '#A79F90',          // disabled
        },
        canvas: {
          DEFAULT: '#EDEBE5',    // paper ground
          raised: '#E2DFD7',     // sunken rails, side panels
          surface: '#F2EFE7',    // leaf: cards, panels, chat surface
          elevated: '#FFFDF8',   // hover / active leaf
          inset: '#E7E3DB',      // input wells
          hairline: '#C9C4B8',   // 1px rules
          'hairline-strong': '#AFA899',
        },
        coral: {
          DEFAULT: '#8E2B25',     // oxblood: proof + primary actions only
          strong: '#6F211D',
          soft: '#B4574E',
          tint: '#F1E2DF',
          glow: 'rgba(142,43,37,0.10)',
        },
        // Legacy aliases — remapped to the new world, no removed classes.
        dark: {
          bg: '#EDEBE5',
          'bg-secondary': '#E2DFD7',
          surface: '#F7F5F0',
          'surface-hover': '#FFFDF8',
          border: '#C9C4B8',
          'border-light': '#AFA899',
          text: '#1B1A17',
          'text-secondary': '#4A463E',
          'text-muted': '#6E685D',
          accent: '#8E2B25',
          'accent-hover': '#6F211D',
          'accent-light': '#B4574E',
          success: '#2F6B4F',
          'success-hover': '#245640',
          danger: '#8E2B25',
          'danger-hover': '#6F211D',
          warning: '#91661C',
        },
        crail: '#8E2B25',
        cloudy: '#6E685D',
        ledger: {
          rail: '#22211E',
          text: '#F7F5F0',
          soft: '#C9C4B8',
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
        // Ledger depth is a 1px rule, never a halo. Shadows are rare and faint.
        'glow': '0 1px 2px rgba(27,26,23,0.06)',
        'glow-sm': '0 1px 1px rgba(27,26,23,0.05)',
        'lift': '0 6px 18px -10px rgba(27,26,23,0.18)',
        'inner-soft': 'inset 0 1px 0 rgba(255,253,248,0.6)',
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