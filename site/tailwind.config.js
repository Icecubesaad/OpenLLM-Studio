import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));

/**
 * Warm-dark and coral tokens mirrored from the app (../tailwind.config.js) so the site
 * can be built and deployed on its own. Coral is the only accent; signal is status only.
 * @type {import('tailwindcss').Config}
 */
export default {
  content: [`${here}*.html`, `${here}src/**/*.{ts,tsx}`],
  theme: {
    extend: {
      colors: {
        ink: {
          DEFAULT: "#faf9f5",
          soft: "#e8e4dc",
          muted: "#a09d96",
          faint: "#6c6a64",
          dim: "#4a4844",
        },
        canvas: {
          DEFAULT: "#141413",
          raised: "#1a1a18",
          surface: "#1f1e1b",
          elevated: "#252320",
          inset: "#0e0e0d",
          hairline: "rgba(250,249,245,0.07)",
          "hairline-strong": "rgba(250,249,245,0.12)",
        },
        coral: {
          DEFAULT: "#C15F3C",
          strong: "#A84E2F",
          soft: "#D47A5A",
          tint: "rgba(193,95,60,0.12)",
          glow: "rgba(193,95,60,0.22)",
          ink: "#ffffff",
        },
        signal: "#7ac090",
        danger: "#e07070",
        warning: "#d4a843",
      },
      fontFamily: {
        sans: ["Inter", "-apple-system", "BlinkMacSystemFont", "Segoe UI", "Roboto", "sans-serif"],
        display: ['"EB Garamond"', "Georgia", "serif"],
        mono: ['"JetBrains Mono"', '"Cascadia Code"', "Consolas", "monospace"],
      },
      borderRadius: {
        chip: "10px",
        control: "12px",
        focal: "20px",
      },
      maxWidth: {
        prose: "62ch",
        page: "1200px",
      },
    },
  },
  plugins: [],
};
