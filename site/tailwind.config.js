import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));

/**
 * Slate & Sodium tokens mirrored from the app (../tailwind.config.js) so the site
 * can be built and deployed on its own. Amber is the only accent; signal is status only.
 * @type {import('tailwindcss').Config}
 */
export default {
  content: [`${here}*.html`, `${here}src/**/*.{ts,tsx}`],
  theme: {
    extend: {
      colors: {
        ink: {
          DEFAULT: "#eef3f8",
          soft: "#d6dfe9",
          muted: "#8d9cac",
          faint: "#627181",
          dim: "#3e4a59",
        },
        canvas: {
          DEFAULT: "#0b1118",
          raised: "#101820",
          surface: "#151e27",
          elevated: "#1c2733",
          inset: "#070b10",
          hairline: "rgba(214,228,243,0.07)",
          "hairline-strong": "rgba(214,228,243,0.12)",
        },
        coral: {
          DEFAULT: "#f7a41d",
          strong: "#e0920f",
          soft: "#ffc15e",
          tint: "rgba(247,164,29,0.12)",
          glow: "rgba(247,164,29,0.22)",
          ink: "#1b1203",
        },
        signal: "#5fd3b3",
        danger: "#e07070",
        warning: "#e6d25a",
      },
      fontFamily: {
        sans: ['"IBM Plex Sans"', "-apple-system", "BlinkMacSystemFont", "Segoe UI", "Roboto", "sans-serif"],
        display: ['"Bricolage Grotesque Variable"', '"IBM Plex Sans"', "sans-serif"],
        mono: ['"IBM Plex Mono"', '"JetBrains Mono"', '"Cascadia Code"', "Consolas", "monospace"],
      },
      borderRadius: {
        chip: "6px",
        control: "10px",
        focal: "14px",
      },
      maxWidth: {
        prose: "62ch",
        page: "1200px",
      },
    },
  },
  plugins: [],
};
