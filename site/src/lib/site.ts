export const VERSION = __APP_VERSION__;
export const REPO = __REPO_URL__;

export const LINKS = {
  repo: REPO,
  releases: `${REPO}/releases/latest`,
  allReleases: `${REPO}/releases`,
  changelog: `${REPO}/blob/main/CHANGELOG.md`,
  license: `${REPO}/blob/main/LICENSE`,
  source: `${REPO}#building-from-source`,
  reportVulnerability: `${REPO}/security/advisories/new`,
} as const;

/** Same URLs the app opens from WhopPaywall / get_whop_checkout_url (src-tauri/src/commands.rs). */
export const CHECKOUT = {
  pro: "https://whop.com/checkout/pro-plan",
  team: "https://whop.com/checkout/team-plan",
  enterprise: "https://whop.com/checkout/enterprise-contact",
} as const;

/**
 * The app ships with license gating off (docs/archive/SUBSCRIPTION_GATING.md, OPENLLM_ENFORCE_GATING).
 * Flip this when enforcement goes live and the pricing notice updates itself.
 */
export const ENFORCEMENT_LIVE = false;

export type OS = "windows" | "macos" | "linux" | "other";

const OS_NAME: Record<OS, string> = {
  windows: "Windows",
  macos: "macOS",
  linux: "Linux",
  other: "",
};

export const downloadLabel = (os: OS) => (os === "other" ? "Download" : `Download for ${OS_NAME[os]}`);

export function detectOS(): OS {
  if (typeof navigator === "undefined") return "other";
  const hint = (navigator.userAgentData?.platform ?? navigator.platform ?? "").toLowerCase();
  const ua = navigator.userAgent.toLowerCase();
  const probe = `${hint} ${ua}`;
  if (/android|iphone|ipad|ipod/.test(probe)) return "other";
  if (probe.includes("win")) return "windows";
  if (probe.includes("mac")) return "macos";
  if (probe.includes("linux") || probe.includes("x11") || probe.includes("cros")) return "linux";
  return "other";
}
