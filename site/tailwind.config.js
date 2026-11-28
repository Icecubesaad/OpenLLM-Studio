import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));

/**
 * Neutral-dark tokens mirrored from the app (../tailwind.config.js) so the site
 * can be built and deployed on its own. No hues: state reads through value and weight.
 * @type {import('tailwindcss').Config}
 */
export default {
  content: [`${here}*.html`, `${here}src/**/*.{ts,tsx}`],
  theme: {
    extend: {
      colors: {
        ink: {
          DEFAULT: "#f5f5f5",
          soft: "#d0d0d0",
          muted: "#9e9e9e",
          faint: "#747474",
          dim: "#5f5f5f",
        },
        canvas: {
          DEFAULT: "#101010",
          raised: "#1a1a1a",
          surface: "#232323",
          elevated: "#2e2e2e",
          inset: "#0a0a0a",
          hairline: "rgba(255,255,255,0.08)",
          "hairline-strong": "rgba(255,255,255,0.14)",
        },
        coral: {
          DEFAULT: "#ededed",
          strong: "#d0d0d0",
          soft: "#ffffff",
          tint: "rgba(255,255,255,0.09)",
          glow: "rgba(255,255,255,0.06)",
          ink: "#101010",
        },
        signal: "#c6c6c6",
        danger: "#f2f2f2",
        warning: "#d2d2d2",
      },
      fontFamily: {
        sans: ['"Public Sans"', "-apple-system", "BlinkMacSystemFont", "Segoe UI", "sans-serif"],
        display: ['"Public Sans"', "-apple-system", "BlinkMacSystemFont", "Segoe UI", "sans-serif"],
        mono: ['"JetBrains Mono"', "ui-monospace", "SFMono-Regular", "Consolas", "monospace"],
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
