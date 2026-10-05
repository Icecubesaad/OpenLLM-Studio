import type { ReactNode } from "react";
import { cx } from "../lib/cx";

const PATHS = {
  sliders: "M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1.5 14h5M9.5 8h5M17.5 16h5",
  shield: "M12 3l7.5 3v5.5c0 4.5-3.2 8.2-7.5 9.5-4.3-1.3-7.5-5-7.5-9.5V6L12 3zM8.8 12l2.4 2.4 4.2-4.6",
  code: "M8 7l-5 5 5 5M16 7l5 5-5 5M13.5 4.5l-3 15",
  circleCheck: "M12 21a9 9 0 100-18 9 9 0 000 18zM8 12.3l2.7 2.7 5.3-5.5",
  history: "M3 12a9 9 0 109-9 9.75 9.75 0 00-6.74 2.74L3 8M3 3v5h5M12 7.5V12l3 2",
  branch: "M6 3v12M18 9a3 3 0 100-6 3 3 0 000 6zM6 21a3 3 0 100-6 3 3 0 000 6zM18 9a9 9 0 01-9 9",
  database: "M12 8c4.4 0 8-1.3 8-3s-3.6-3-8-3-8 1.3-8 3 3.6 3 8 3zM4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3",
  lock: "M6.5 11h11A2.5 2.5 0 0120 13.5v6a2.5 2.5 0 01-2.5 2.5h-11A2.5 2.5 0 014 19.5v-6A2.5 2.5 0 016.5 11zM8 11V7.5a4 4 0 118 0V11",
  users: "M16 21v-1.5a4 4 0 00-4-4H7a4 4 0 00-4 4V21M9.5 11.5a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM21 21v-1.5a4 4 0 00-3-3.9M16 4.3a3.5 3.5 0 010 6.7",
  list: "M9 6h12M9 12h12M9 18h12M4 6h.01M4 12h.01M4 18h.01",
  file: "M14 3H7.5A2.5 2.5 0 005 5.5v13A2.5 2.5 0 007.5 21h9a2.5 2.5 0 002.5-2.5V8l-5-5zM14 3v5h5M9 13h6M9 17h6",
  fileCheck: "M14 3H7.5A2.5 2.5 0 005 5.5v13A2.5 2.5 0 007.5 21h9a2.5 2.5 0 002.5-2.5V8l-5-5zM14 3v5h5M9.5 14.5l2 2 3.5-3.7",
  key: "M7.5 20.5a4.5 4.5 0 100-9 4.5 4.5 0 000 9zM11 12l10-10M16 7l3 3M18.5 4.5l2 2",
  wifiOff: "M2 8.8a15 15 0 015-3M10 5.2A15 15 0 0122 8.8M5 12.9a10 10 0 015.2-2.8M13.8 10.1a10 10 0 015.2 2.8M8.5 16.4a5 5 0 017 0M12 20h.01M3 3l18 18",
  cpu: "M8.5 6h7A2.5 2.5 0 0118 8.5v7a2.5 2.5 0 01-2.5 2.5h-7A2.5 2.5 0 016 15.5v-7A2.5 2.5 0 018.5 6zM10 10h4v4h-4zM9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3",
  server: "M6 3h12a2.5 2.5 0 012.5 2.5v3A2.5 2.5 0 0118 11H6a2.5 2.5 0 01-2.5-2.5v-3A2.5 2.5 0 016 3zM6 13h12a2.5 2.5 0 012.5 2.5v3A2.5 2.5 0 0118 21H6a2.5 2.5 0 01-2.5-2.5v-3A2.5 2.5 0 016 13zM7.5 7h.01M7.5 17h.01",
  folder: "M3 7.5A2.5 2.5 0 015.5 5H9l2 2.5h7.5A2.5 2.5 0 0121 10v7.5a2.5 2.5 0 01-2.5 2.5h-13A2.5 2.5 0 013 17.5v-10z",
  terminal: "M4 17l6-5-6-5M12 19h8",
  monitor: "M5.5 4h13A2.5 2.5 0 0121 6.5v8a2.5 2.5 0 01-2.5 2.5h-13A2.5 2.5 0 013 14.5v-8A2.5 2.5 0 015.5 4zM8 21h8M12 17v4",
  laptop: "M6 5h12a2 2 0 012 2v9H4V7a2 2 0 012-2zM2 19.5h20",
  download: "M12 3v12M7 10.5l5 5 5-5M4.5 20h15",
  package: "M12 2.8l8 4.2v10l-8 4.2-8-4.2V7l8-4.2zM4.5 7.2L12 11.5l7.5-4.3M12 11.5V21",
  check: "M5 12.5l4.5 4.5L19 7.5",
  globe: "M12 21a9 9 0 100-18 9 9 0 000 18zM3 12h18M12 3a14 14 0 010 18M12 3a14 14 0 000 18",
  cloud: "M7 18.5a4.5 4.5 0 01-.7-8.95A6 6 0 0117.8 8.6 4.5 4.5 0 0117 18.5H7z",
  activity: "M3 12h4l3-8 4 16 3-8h4",
  plug: "M9 2v5M15 2v5M6 7h12v4a6 6 0 01-12 0V7zM12 17v5",
  book: "M12 6.5C10.5 5.3 8.3 4.7 5 4.7v13.6c3.3 0 5.5.6 7 1.8 1.5-1.2 3.7-1.8 7-1.8V4.7c-3.3 0-5.5.6-7 1.8zM12 6.5v13.6",
  info: "M12 21a9 9 0 100-18 9 9 0 000 18zM12 11v5M12 8h.01",
  search: "M11 18a7 7 0 100-14 7 7 0 000 14zM20.5 20.5L16 16",
  zap: "M13 2.5L4.5 13.5H11l-1 8 8.5-11H12l1-8z",
  refresh: "M20.5 12a8.5 8.5 0 01-14.9 5.6M3.5 12a8.5 8.5 0 0114.9-5.6M18.5 3v4h-4M5.5 21v-4h4",
  alert: "M12 3.5l9.5 16.5h-19L12 3.5zM12 10v4.5M12 17.5h.01",
  github: "M9 19c-4.5 1.4-4.5-2.2-6.3-2.7M15.5 21v-3.3c0-1 .1-1.4-.5-2 2.7-.3 5.5-1.3 5.5-6a4.7 4.7 0 00-1.3-3.3 4.4 4.4 0 00-.1-3.3s-1-.3-3.4 1.3a11.6 11.6 0 00-6 0C7.3 2.8 6.3 3.1 6.3 3.1a4.4 4.4 0 00-.1 3.3A4.7 4.7 0 005 9.7c0 4.7 2.8 5.7 5.5 6-.5.5-.6 1.1-.5 2V21",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 20, className, strokeWidth = 1.7 }: { name: IconName; size?: number; className?: string; strokeWidth?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={cx("flex-none", className)}
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

/** Rounded tile that gives an icon some weight. */
export function IconTile({
  name,
  tone = "coral",
  size = "md",
  className,
  children,
}: {
  name?: IconName;
  tone?: "coral" | "quiet" | "ok";
  size?: "sm" | "md" | "lg";
  className?: string;
  children?: ReactNode;
}) {
  const box = size === "lg" ? "h-14 w-14 rounded-2xl" : size === "sm" ? "h-9 w-9 rounded-[11px]" : "h-11 w-11 rounded-[13px]";
  const icon = size === "lg" ? 26 : size === "sm" ? 17 : 21;
  const look =
    tone === "coral"
      ? "bg-[linear-gradient(180deg,rgba(193,95,60,0.26),rgba(193,95,60,0.1))] text-[#e9a58b] shadow-[inset_0_1px_0_rgba(255,255,255,0.1),0_8px_18px_-10px_rgba(193,95,60,0.7)] ring-1 ring-inset ring-coral/25"
      : tone === "ok"
        ? "bg-[linear-gradient(180deg,rgba(122,192,144,0.2),rgba(122,192,144,0.08))] text-signal ring-1 ring-inset ring-signal/25"
        : "bg-white/[0.06] text-ink-soft ring-1 ring-inset ring-white/[0.07]";
  return (
    <span className={cx("flex flex-none items-center justify-center", box, look, className)}>
      {name ? <Icon name={name} size={icon} /> : children}
    </span>
  );
}
