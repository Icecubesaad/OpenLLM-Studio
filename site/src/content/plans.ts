import { CHECKOUT } from "../lib/site";

/**
 * Tiers, limits and features mirror the license manager the app enforces
 * (src-tauri/src/license_manager.rs: LicenseTier::features, monthly_agent_sessions, max_active_mcp_servers).
 * Prices are not defined anywhere in the app, so they come from here: set a string to show it, leave null to send people to checkout.
 */
export type PlanId = "free" | "pro" | "team" | "enterprise";
export type Cell = boolean | string;

export interface Plan {
  id: PlanId;
  name: string;
  blurb: string;
  price: string | null;
  priceNote: string;
  cta: { label: string; href: string; external?: boolean };
}

export const PLANS: Plan[] = [
  {
    id: "free",
    name: "Free",
    blurb: "Personal, non-commercial and evaluation use.",
    price: "$0",
    priceNote: "No account needed",
    cta: { label: "Download", href: "/download" },
  },
  {
    id: "pro",
    name: "Pro",
    blurb: "Unlimited sessions, cloud providers and compliance exports.",
    price: null,
    priceNote: "Price shown at checkout",
    cta: { label: "Get Pro", href: CHECKOUT.pro, external: true },
  },
  {
    id: "team",
    name: "Team",
    blurb: "Shared models, shared policy and a team dashboard.",
    price: null,
    priceNote: "Price shown at checkout",
    cta: { label: "Get Team", href: CHECKOUT.team, external: true },
  },
  {
    id: "enterprise",
    name: "Enterprise",
    blurb: "Single sign-on, air-gap and deployment controls.",
    price: null,
    priceNote: "Contact us for a quote",
    cta: { label: "Contact sales", href: CHECKOUT.enterprise, external: true },
  },
];

export interface FeatureRow {
  label: string;
  /** Free, Pro, Team, Enterprise. */
  values: [Cell, Cell, Cell, Cell];
}

export interface FeatureGroup {
  title: string;
  rows: FeatureRow[];
}

export const FEATURES: FeatureGroup[] = [
  {
    title: "Agent and models",
    rows: [
      { label: "Local models on the llama.cpp runtime", values: [true, true, true, true] },
      { label: "Agent sessions", values: ["3 a month", "Unlimited", "Unlimited", "Unlimited"] },
      { label: "Active MCP servers", values: ["2", "Unlimited", "Unlimited", "Unlimited"] },
      { label: "Cloud providers with your own key (OpenRouter, OpenAI, Claude)", values: [false, true, true, true] },
      { label: "Semantic search", values: [false, true, true, true] },
    ],
  },
  {
    title: "Compliance",
    rows: [{ label: "Audit exports for your own review (GDPR data, HIPAA-format report, residency, SOC 2 evidence)", values: [false, true, true, true] }],
  },
  {
    title: "Teams",
    rows: [
      { label: "Team dashboard and usage reporting API", values: [false, false, true, true] },
      { label: "Shared model registry and shared sessions", values: [false, false, true, true] },
      { label: "Settings enforcement (local-only, allowed models, blocked providers)", values: [false, false, true, true] },
      { label: "Cluster mode: pool GPUs across machines", values: [false, false, true, true] },
    ],
  },
  {
    title: "Deployment",
    rows: [
      { label: "Single sign-on (OIDC)", values: [false, false, false, true] },
      { label: "Air-gapped mode", values: [false, false, false, true] },
      { label: "Proxy support", values: [false, false, false, true] },
      { label: "Control over automatic updates", values: [false, false, false, true] },
      { label: "Custom report templates", values: [false, false, false, true] },
    ],
  },
];

export const FAQ: Array<{ q: string; a: string }> = [
  {
    q: "How are seats counted?",
    a: "Every license carries a seat limit that is set when it is issued, and a single seat by default. Team features run from a team host: one admin’s copy of the app serves the shared registry, prompts and policy, and teammates connect to it.",
  },
  {
    q: "Does it work offline?",
    a: "Yes. Inference and the agent run on your machine, so once a model and its runtime are downloaded you can work without a connection. A paid license is checked against the billing provider when you activate it and again every 24 hours. If the check can’t reach the network, a 14-day offline grace period applies before the app returns to the free plan.",
  },
  {
    q: "What data do you collect?",
    a: "The app ships no analytics SDK. The one telemetry feature, a counter of MCP server start outcomes, is off until you opt in and stays in a file on your computer. The Security and privacy page lists every network destination and when it is used.",
  },
  {
    q: "How is it licensed?",
    a: "The source is under the Business Source License 1.1. Personal, non-commercial and evaluation use is covered by the free plan. Commercial use needs a separate commercial license, so start with Pro, Team or Enterprise. The license names 1 January 2028 as its change date, after which the software may be released under Apache 2.0. Each model you run keeps its own license.",
  },
  {
    q: "Where does checkout happen?",
    a: "Checkout is hosted by Whop, and the license key you receive is activated in the app under Settings, then License. The Enterprise link goes to a contact page rather than a card checkout.",
  },
  {
    q: "Can we run it on a locked-down network?",
    a: "Enterprise adds an air-gapped mode, proxy settings and control over automatic updates. Teams can also force local-only models and block named cloud providers from the team host.",
  },
  {
    q: "Which models can we run?",
    a: "Any GGUF model the llama.cpp runtime supports, from Hugging Face or the in-app catalog. Check each model’s license before you use it commercially.",
  },
];
