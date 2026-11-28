# OpenLLM Studio SEO Strategy & 90-Day Roadmap

**Version:** 1.0  
**Date:** July 2026  
**Domain:** https://openllm-studio.vercel.app  
**Prepared for:** OpenLLM Studio team  
**Goal:** Build sustainable organic search traffic and outrank the incumbent local-LLM desktop apps by fixing technical indexability, targeting high-intent keywords, and publishing authoritative comparison/use-case content.

---

## 1. Executive Summary

OpenLLM Studio competes in the crowded "run LLMs locally" market against well-funded, high-DA incumbents: **Ollama**, **LM Studio**, **Jan**, **GPT4All**, **AnythingLLM**, and a growing army of inference engines / coding agents. The product differentiators are strong:

- Zero-terminal, zero-Ollama setup
- Hardware scan + AI model wizard
- Hugging Face integration
- Autonomous coding agent
- Team/Enterprise features (Git bridge, shared endpoints, RBAC)

**The SEO problem is equally clear:** the site is a client-side rendered (CSR) React SPA with only one crawlable HTML file, no dynamic per-route meta data, no XML sitemap, and only the home page visibly indexed. Google can see the home-page title/description, but deeper routes (`/download`, `/pricing`, `/enterprise`) return the same empty `index.html` shell. This makes it impossible to rank for the long-tail, high-intent queries that actually convert.

This document lays out a **90-day, three-phase plan**:

1. **Foundation (Days 1–30):** Fix indexability, add SSR/SSG, deploy sitemap/robots/structured data, and establish measurement.
2. **Content & Keywords (Days 31–60):** Launch comparison pages, OS-specific download guides, model-specific pages, and use-case content.
3. **Authority & Optimization (Days 61–90):** Build internal links, earn backlinks via open-source/community play, optimize Core Web Vitals, and iterate based on Search Console data.

If executed, the site should begin ranking for dozens of long-tail local-LLM and local-coding-agent queries within 90 days, with a clear path to competing for head terms within 6–12 months.

---

## 2. Current State Audit

### 2.1 Technical SEO

| Element | Current State | Impact | Priority |
|---|---|---|---|
| Rendering | Vite + React SPA; `vercel.json` rewrites every path to `index.html` | Google only reliably indexes `/`; deeper pages appear as duplicates or empty shells | **P0** |
| Title tag | Static `"OpenLLM Studio"` on all routes | No keyword targeting; click-through rate (CTR) suffers | **P0** |
| Meta description | Static description in `index.html`; duplicated on all routes | Same snippet shown everywhere; poor relevance signals | **P0** |
| Canonical tags | Missing | Risk of duplicate content across `/download`, `/pricing`, etc. | **P0** |
| Open Graph / Twitter | Static tags referencing root-level PNG; title/description generic | Social sharing looks identical for every page; missed CTR opportunity | **P1** |
| Sitemap | Missing | Google cannot discover routes efficiently | **P0** |
| robots.txt | Allows all crawlers but has no `Sitemap:` directive | Wastes crawl budget | **P1** |
| Structured data | None | Missed rich-results eligibility (SoftwareApplication, FAQ, HowTo, Organization) | **P1** |
| Heading hierarchy | H1 only on home page; other routes lack semantic HTML in initial payload | Weak topical signals | **P1** |
| URLs | Clean (`/download`, `/pricing`, `/enterprise`) | Good structure, but useless if not server-rendered | — |
| Internal linking | Client-side `navigate()` calls; no `<a href>` fallback for crawlers | Link equity does not flow; crawlers cannot follow | **P1** |
| Images | OG/Twitter image is a raw logo with no dimensions; GIF demo has `loading="lazy"` | Largest Contentful Paint (LCP) may be delayed; social image not optimized | **P2** |
| Performance | Vite build + SWC; likely fast once JS executes, but TTFB/LCP unverified | Needs Vercel Analytics / PageSpeed validation | **P2** |
| Mobile | Responsive Tailwind layout | Likely good, but needs Search Console Mobile Usability verification | **P2** |

### 2.2 Indexability Findings

- `site:openllm-studio.vercel.app` returns only the home page.
- The home page description in SERPs is adequate but generic.
- No other route is indexed, confirming that the SPA architecture is blocking page-level discovery.
- The GitHub repo outranks the site for brand queries, which is acceptable but means the site must own non-brand local-LLM terms.

### 2.3 Brand Search Challenge

A direct competitor for the brand name exists: **bentoml/OpenLLM** is a server framework for running open-source LLMs as OpenAI-compatible APIs. It is not a desktop app, but it dominates "OpenLLM" SERP real estate. Our strategy must:

1. Always use the full brand phrase **"OpenLLM Studio"** in titles/H1s.
2. Own the modifier space: "OpenLLM Studio download", "OpenLLM Studio vs Ollama", "OpenLLM Studio coding agent".
3. Build branded anchors from GitHub README, Product Hunt, release notes, and community posts back to the site.

### 2.4 Content Gaps vs. Competitors

Competitors rank for content types we currently lack:

| Competitor | Indexed Page Types We Should Emulate |
|---|---|
| **Ollama** | Model library (`/library`), model detail pages, docs, blog, registry pages |
| **LM Studio** | Model hub pages (`/models/...`), model-specific landing pages, docs |
| **Jan** | Cookbook/guides (`cookbook.jan.ai`), changelog, privacy page, setup guides |
| **GPT4All** | Docs (`docs.gpt4all.io`), LocalDocs page, quickstart, FAQ, Python SDK |
| **AnythingLLM** | Feature pages, "any LLM, any document, any agent" use-case copy |

---

## 3. Competitive Landscape

### 3.1 Direct Competitors (Desktop Local-LLM Apps)

| Competitor | Domain Authority* | SEO Strengths | SEO Weaknesses |
|---|---|---|---|
| **Ollama** | Very high | Massive model library, registry pages, CLI/docs, strong backlink profile from GitHub/dev community | CLI-focused; GUI/comparison content thinner |
| **LM Studio** | High | Polished model hub (`lmstudio.ai/models/...`), frequent model-specific landing pages, SDK docs | Closed-source; comparison content limited |
| **Jan** | Medium-high | Open-source story, cookbook subdomain, privacy-first messaging, changelog | Smaller model library; less technical SEO depth |
| **GPT4All** | Medium | Mature docs subdomain, LocalDocs feature page, Python SDK content | Desktop UI less modern; weaker social signals |
| **AnythingLLM** | Medium | Strong feature/use-case copy, RAG positioning, enterprise messaging | Less focus on raw inference/coding workflows |
| **LocalGPT** | Low-medium | Aggressive comparison table vs. Ollama/ChatGPT/Claude | Thin content; single-page site |
| **OwLLM / KathaGPT / Local Forge** | Low | Niche positioning (multi-agent, CLI-only, Canadian-made) | Tiny backlink profiles; low trust |

\* Estimated by SERP presence and backlink visibility; no paid tool access for exact scores.

### 3.2 Indirect Competitors (Coding Agents / Local AI Tools)

These tools target overlapping keywords like "local AI coding agent", "autonomous coding agent", and "offline coding assistant":

- **Aider** (terminal coding agent)
- **Continue / Cline** (VS Code extensions)
- **Grinta Coding Agent**
- **Idle Hands**
- **QodeX**
- **LocalForge**
- **Rasputin Coder**

Most are GitHub-first with minimal SEO-optimized sites, creating an opportunity for OpenLLM Studio to own the intersection of **local LLM + coding agent**.

### 3.3 Positioning Opportunity

The white space is the combination of three vectors:

1. **No-terminal setup** (vs. Ollama/llama.cpp)
2. **Hardware-aware model recommendations** (vs. generic model browsers)
3. **Autonomous coding agent that runs locally** (vs. cloud coding agents like Copilot/Cursor/Claude Code)

Our SEO narrative should repeat these themes: *"The local AI workstation with a built-in coding agent — no terminal, no cloud, no setup."*

---

## 4. Keyword Strategy

### 4.1 Keyword Categories

Group targets by funnel stage and search intent.

#### Category A — Brand / Navigational
- openllm studio
- openllm studio download
- openllm studio github
- openllm studio pricing
- openllm studio vs ollama
- openllm studio coding agent

#### Category B — Problem / Informational (High volume, lower intent)
- how to run llms locally
- run llms locally windows
- run llms locally mac
- run llms locally linux
- best local llm app
- best local llm software
- local llm comparison
- how to run open source llm on pc

#### Category C — Commercial Investigation (High intent)
- best local llm gui
- ollama alternative
- lm studio alternative
- jan ai alternative
- gpt4all alternative
- local llm app with gui
- offline ai assistant
- private ai desktop app
- local ai coding agent
- autonomous coding agent local llm
- offline coding assistant

#### Category D — Model / Hardware Specific (Long-tail, strong intent)
- run llama 3.3 locally
- run qwen 3 locally
- run deepseek r1 locally
- run gemma 4 locally
- best model for rtx 4090 local llm
- best model for 16gb vram
- best quantization for rtx 3060
- local llm for apple silicon
- local llm for amd gpu
- local llm cpu only

#### Category E — Feature / Use-Case
- hugging face gguf download gui
- local ai code generator
- offline code assistant
- private coding ai
- local rag desktop app
- document chat local llm
- team local llm deployment
- air gapped llm deployment

### 4.2 Priority Keyword Matrix (90-Day Focus)

| Priority | Keyword / Phrase | Intent | Difficulty* | Target Page |
|---|---|---|---|---|
| P0 | openllm studio download | Brand/Transactional | Low | `/download` |
| P0 | openllm studio vs ollama | Commercial | Low | `/compare/ollama` |
| P0 | local llm coding agent | Commercial | Medium | `/coding-agent` |
| P0 | autonomous coding agent local llm | Commercial | Medium | `/coding-agent` |
| P1 | best local llm app | Commercial | High | `/best-local-llm-app` |
| P1 | ollama alternative | Commercial | Medium | `/compare/ollama` |
| P1 | lm studio alternative | Commercial | Medium | `/compare/lm-studio` |
| P1 | run llms locally windows | Informational | Medium | `/guides/run-llms-locally-windows` |
| P1 | run llms locally mac | Informational | Medium | `/guides/run-llms-locally-mac` |
| P1 | run llms locally linux | Informational | Medium | `/guides/run-llms-locally-linux` |
| P1 | local llm for apple silicon | Informational | Medium | `/guides/local-llm-apple-silicon` |
| P2 | run llama 3.3 locally | Informational | Medium | `/models/llama-3-3` |
| P2 | run qwen 3 locally | Informational | Medium | `/models/qwen-3` |
| P2 | best model for rtx 4090 | Informational | Medium | `/hardware/rtx-4090` or `/wizard` |
| P2 | hugging face gguf download | Informational | Low | `/features/hugging-face` |
| P2 | offline coding assistant | Commercial | Medium | `/coding-agent` |

\* Difficulty is estimated from SERP competitiveness and incumbent backlink strength.

### 4.3 Keyword Sourcing Notes

- No paid SEO tool is currently available. Keywords were derived from:
  - SERP analysis of competitor pages
  - Google autocomplete and "People also ask" patterns
  - GitHub topics and tags from related projects
  - Reddit/dev.to/Discord community language around local LLMs
- Once Google Search Console and Ahrefs/SEMrush free trials are available, refine the list with actual click and volume data.

---

## 5. Content Strategy

### 5.1 Page-Level Roadmap

Create **at least 12 new indexed pages** in the first 90 days. Each page must have:

- Unique title (≤ 60 chars)
- Unique meta description (≤ 160 chars)
- Single H1
- Semantic H2/H3 hierarchy
- 500–1,500 words of indexable content
- At least one internal link to `/download`
- Schema markup where applicable

#### Immediate Pages (Launch in Month 1)

| Page | URL | Primary Keyword | Content Type |
|---|---|---|---|
| Download | `/download` | openllm studio download | Product download + OS picker |
| vs Ollama | `/compare/ollama` | openllm studio vs ollama, ollama alternative | Comparison table |
| vs LM Studio | `/compare/lm-studio` | lm studio alternative, openllm studio vs lm studio | Comparison table |
| Coding Agent | `/coding-agent` | local llm coding agent, autonomous coding agent local llm | Feature + use-case |

#### Month 2 Pages

| Page | URL | Primary Keyword | Content Type |
|---|---|---|---|
| Best Local LLM App | `/best-local-llm-app` | best local llm app | Roundup + honest rankings |
| Windows Guide | `/guides/run-llms-locally-windows` | run llms locally windows | Step-by-step tutorial |
| Mac Guide | `/guides/run-llms-locally-mac` | run llms locally mac | Step-by-step tutorial |
| Linux Guide | `/guides/run-llms-locally-linux` | run llms locally linux | Step-by-step tutorial |
| Apple Silicon Guide | `/guides/local-llm-apple-silicon` | local llm for apple silicon | Hardware-specific guide |
| Hugging Face Integration | `/features/hugging-face` | hugging face gguf download | Feature deep-dive |

#### Month 3 Pages

| Page | URL | Primary Keyword | Content Type |
|---|---|---|---|
| Model: Llama 3.3 | `/models/llama-3-3` | run llama 3.3 locally | Model card + setup |
| Model: Qwen 3 | `/models/qwen-3` | run qwen 3 locally | Model card + setup |
| Hardware: RTX 4090 | `/hardware/rtx-4090` | best model for rtx 4090 local llm | Hardware-specific recommendation |
| Privacy / Security | `/privacy` | private ai desktop app | Trust + feature page |
| Team / Enterprise | `/enterprise` | team local llm deployment | Solution page |

### 5.2 Content Templates

#### Comparison Page Template (`/compare/<competitor>`)

1. H1: *"OpenLLM Studio vs [Competitor]: Which Local LLM App is Right for You?"*
2. Intro: 2–3 sentences summarizing the verdict.
3. Quick comparison table (features, privacy, setup, OS support, pricing).
4. H2 sections:
   - Setup & Ease of Use
   - Model Support
   - Privacy & Offline Use
   - Coding / Agent Features
   - Pricing
   - Who Should Use Which
5. CTA: *"Download OpenLLM Studio free"* + link to `/download`.
6. FAQ schema with 3–5 questions.

#### Guide Template (`/guides/<topic>`)

1. H1: target keyword.
2. Prerequisites (RAM, GPU, OS version).
3. Step-by-step instructions using OpenLLM Studio screenshots/GIFs.
4. Troubleshooting section.
5. Related models/hardware links.
6. HowTo schema.

#### Model Card Template (`/models/<model>`)

1. H1: *"Run [Model] Locally with OpenLLM Studio"*
2. Model overview (params, context, quantization options).
3. Hardware requirements table.
4. Step-by-step download/run instructions.
5. Benchmark notes (token/sec on common GPUs if available).
6. Related models.

### 5.3 Blog / Editorial Calendar (Optional but Recommended)

If a `/blog` route is added, publish 1–2 posts per month:

- **Week 1:** "The Best Local LLMs for Coding in 2026"
- **Week 3:** "How We Built a Local-First Coding Agent Without the Cloud"
- **Week 5:** "Quantization Explained: Q4 vs Q5 vs Q8 for Local LLMs"
- **Week 7:** "Local LLM Hardware Guide: What GPU, RAM, and SSD You Actually Need"
- **Week 9:** "OpenLLM Studio vs AnythingLLM: A Privacy-First Comparison"
- **Week 11:** "Running 70B Models on Consumer Hardware: A Step-by-Step Guide"

Blog posts feed the content engine and earn natural backlinks; comparison/model pages capture direct commercial intent.

---

## 6. Technical SEO Recommendations

### 6.1 P0 — Fix Indexability (Do First)

#### Option A: Static Site Generation (SSG) with `vite-plugin-ssg` or Astro Migration (Recommended)

- Pre-render all public pages to static HTML at build time.
- Keeps current React components; adds static outputs for `/download`, `/pricing`, `/compare/*`, `/guides/*`, etc.
- Best for SEO because every URL has unique, crawlable HTML.

#### Option B: Server-Side Rendering (SSR) with Vercel

- Use `vite-plugin-ssr` or migrate to Next.js on Vercel.
- More complex but enables dynamic model pages from a CMS/database later.

#### Option C: Prerender + `react-snap` / `rendertron` (Short-term Band-Aid)

- Use `react-snap` to generate static HTML for a fixed set of routes.
- Fastest to implement but harder to maintain.

**Recommendation:** Choose Option A if the team wants to keep the Vite stack. If future scalability (dynamic model cards, blog CMS) matters, budget for Option B within 6 months.

### 6.2 P0 — Dynamic Meta Tags

Implement per-route metadata. Example for `/download`:

```html
<title>Download OpenLLM Studio — Free Local LLM App for Windows, Mac & Linux</title>
<meta name="description" content="Download OpenLLM Studio and run LLMs locally in minutes. Auto-detects your GPU, recommends the best model, and works fully offline. Free for Windows, Mac, and Linux.">
<link rel="canonical" href="https://openllm-studio.vercel.app/download">
<meta property="og:title" content="Download OpenLLM Studio — Free Local LLM App">
<meta property="og:description" content="Run LLMs locally with zero setup. Hardware wizard, Hugging Face integration, and autonomous coding agent included.">
<meta property="og:url" content="https://openllm-studio.vercel.app/download">
```

### 6.3 P0 — XML Sitemap

Create `public/sitemap.xml` at build time. Include:

- `/`
- `/download`
- `/pricing`
- `/enterprise`
- `/compare/ollama`
- `/compare/lm-studio`
- `/compare/jan`
- `/compare/gpt4all`
- `/coding-agent`
- `/guides/run-llms-locally-windows`
- `/guides/run-llms-locally-mac`
- `/guides/run-llms-locally-linux`
- `/models/llama-3-3`
- `/models/qwen-3`
- `/blog/*` (when live)

Update `robots.txt`:

```txt
User-agent: *
Allow: /
Sitemap: https://openllm-studio.vercel.app/sitemap.xml
```

### 6.4 P1 — Structured Data

Add JSON-LD to every page type:

- **Home / Download:** `SoftwareApplication` schema with `offers`, `aggregateRating`, `operatingSystem`, `applicationCategory`.
- **Comparison pages:** `Product` or `SoftwareApplication` for both products + `FAQPage`.
- **Guides:** `HowTo` schema.
- **Model cards:** `TechArticle` or `HowTo`.
- **Organization:** `Organization` on every page (logo, name, URL, sameAs GitHub/Twitter).

### 6.5 P1 — Internal Linking

- Convert navigation buttons that use `navigate()` to real `<a href="...">` elements.
- Add breadcrumb navigation on guides/comparison/model pages.
- Add "Related" sections at the bottom of each guide/model page.
- Ensure footer links to `/download`, `/pricing`, `/enterprise`, `/compare/*`, and `/guides/*`.

### 6.6 P2 — Performance & Core Web Vitals

- Verify LCP, INP, CLS in Vercel Speed Insights.
- Preload the hero font/display font.
- Replace the large demo GIF with an optimized WebM/MP4 video or lazy-load below the fold.
- Add `width`/`height` to the OG/Twitter image.
- Enable Brotli compression on Vercel (default).
- Audit third-party scripts (Product Hunt badge, Vercel Analytics).

### 6.7 P2 — Accessibility

- Ensure color contrast meets WCAG 2.1 AA.
- Add `aria-label` to icon-only buttons.
- Verify keyboard navigation through modal dialogs.
- Accessibility improvements indirectly help SEO via user signals and legal risk reduction.

---

## 7. Off-Page SEO & Authority

### 7.1 Backlink Targets

Priority properties to link back to `https://openllm-studio.vercel.app`:

1. **GitHub repository README** — add prominent website link at the top.
2. **Product Hunt listing** — ensure the "Visit website" button points to the site.
3. **Release notes** — link every GitHub release to relevant `/download` or `/changelog` page.
4. **Dev.to / Medium / Hashnode** — publish launch and tutorial posts.
5. **Reddit communities** — r/LocalLLaMA, r/Ollama, r/MachineLearning (follow community rules; do not spam).
6. **YouTube demos** — link in descriptions.
7. **Hacker News Show HN** — one well-timed launch post.

### 7.2 Digital PR Angles

- **Privacy story:** "An AI coding agent that never phones home" — pitch to privacy/dev outlets.
- **Open source story:** "Open-source alternative to Cursor/Copilot that runs on your GPU".
- **Benchmark story:** Share token/sec benchmarks for popular GPUs vs. Ollama/LM Studio.

### 7.3 Social Signals

- Maintain active X/Twitter with release updates and tips.
- Create a short-form video series: "Local LLM in 60 seconds".
- Encourage GitHub stars; high star velocity improves trust signals.

---

## 8. 90-Day Execution Roadmap

### Phase 1 — Foundation (Days 1–30)

**Goal:** Make the site indexable and measurable.

| Week | Tasks | Owner | Success Signal |
|---|---|---|---|
| 1 | Choose SSG/SSR approach; scaffold route metadata system | Engineering | Build succeeds with per-route titles |
| 1 | Set up Google Search Console + GA4 on the live domain | Marketing/Founder | Properties verified |
| 1 | Update `robots.txt` with sitemap directive | Engineering | `robots.txt` returns sitemap URL |
| 2 | Implement dynamic title/description/canonical/OG for all existing routes | Engineering | `/download` and `/pricing` have unique tags |
| 2 | Generate static HTML for `/download`, `/pricing`, `/enterprise`, `/compare/*`, `/guides/*` | Engineering | URLs return 200 with rendered content (no JS) |
| 3 | Create and submit XML sitemap | Engineering | Sitemap indexed in GSC |
| 3 | Add Organization + SoftwareApplication structured data | Engineering | Rich Results Test passes |
| 3 | Audit Core Web Vitals in Vercel Speed Insights | Engineering | LCP < 2.5s, CLS < 0.1 |
| 4 | Build `/compare/ollama` and `/compare/lm-studio` pages | Content + Engineering | Pages live with HowTo/FAQ schema |
| 4 | Add real `<a href>` internal links and breadcrumbs | Engineering | Link crawler (e.g., Screaming Frog free) finds all pages |

### Phase 2 — Content & Keywords (Days 31–60)

**Goal:** Launch the content engine and capture commercial-intent queries.

| Week | Tasks | Owner | Success Signal |
|---|---|---|---|
| 5 | Build `/coding-agent` feature page | Content + Engineering | Page ranks for "local llm coding agent" within 30 days |
| 5 | Publish Windows setup guide | Content | Indexed, unique title/description |
| 6 | Publish Mac + Linux setup guides | Content | Indexed |
| 6 | Create Apple Silicon hardware guide | Content | Indexed |
| 7 | Build `/best-local-llm-app` roundup | Content | Indexed |
| 7 | Build model card: `/models/llama-3-3` | Content + Engineering | Indexed |
| 8 | Build model card: `/models/qwen-3` | Content + Engineering | Indexed |
| 8 | Create `/features/hugging-face` page | Content | Indexed |

### Phase 3 — Authority & Optimization (Days 61–90)

**Goal:** Build backlinks, optimize CTR, and iterate.

| Week | Tasks | Owner | Success Signal |
|---|---|---|---|
| 9 | Add `/compare/jan` and `/compare/gpt4all` | Content | Indexed |
| 9 | Update GitHub README with strong website CTA and comparison links | Founder | Referral traffic increase |
| 10 | Launch Product Hunt/update existing PH listing | Founder | Backlink + traffic spike |
| 10 | Publish first blog post or guest post on dev.to | Content | Backlink + indexed post |
| 11 | Optimize meta descriptions based on GSC CTR data | Content | CTR improvement on top 10 queries |
| 11 | Build hardware-specific pages (`/hardware/rtx-4090`, `/hardware/apple-silicon`) | Content | Indexed |
| 12 | Create `/privacy` trust page and `/enterprise` solution page | Content | Indexed |
| 12 | Compile 90-day report: impressions, clicks, indexed pages, rankings | Marketing | Report delivered |

---

## 9. Measurement Plan

### 9.1 KPIs

| KPI | Baseline (July 2026) | 90-Day Target | 6-Month Target |
|---|---|---|---|
| Indexed pages | 1 (home page) | 12+ | 25+ |
| Total clicks / 28 days | Unknown | Baseline + 200% | Baseline + 500% |
| Total impressions / 28 days | Unknown | Baseline + 300% | Baseline + 1,000% |
| Avg. position for brand queries | Unknown | Top 3 | #1 |
| Avg. position for "local llm coding agent" | Not ranking | Top 20 | Top 10 |
| Ranking keywords | Unknown | 50+ | 200+ |
| Referring domains | Unknown | 10+ new | 30+ new |
| Core Web Vitals | Unverified | All green | All green |

### 9.2 Free Tool Stack

| Tool | Purpose | Setup |
|---|---|---|
| **Google Search Console** | Index coverage, query performance, CTR | Add property for `https://openllm-studio.vercel.app` |
| **Google Analytics 4** | Traffic, conversions, events | Add GA4 tag via Vercel or in `index.html` |
| **Vercel Analytics** | Real user traffic already active | Monitor Web Vitals and page views |
| **Vercel Speed Insights** | Core Web Vitals | Enable in project dashboard |
| **Ahrefs Webmaster Tools (free)** | Backlink audit, keyword rankings | Verify site ownership |
| **Bing Webmaster Tools** | Bing/Yahoo indexing | Add property and submit sitemap |
| **PageSpeed Insights** | Lab/Core Web Vitals checks | Test key URLs monthly |
| **Schema Markup Validator** | Structured data validation | Test new page types |

### 9.3 Rank Tracking (No Paid Tool)

- Use **Ahrefs Webmaster Tools** free tier for weekly keyword snapshots.
- Manually track 20 priority keywords in a spreadsheet.
- Use Google Search Console "Queries" report as the source of truth.

### 9.4 Reporting Cadence

- **Weekly:** Check GSC coverage, index status, and top queries.
- **Monthly:** Review KPI dashboard, update keyword tracker, publish content.
- **Quarterly:** Full SEO audit, roadmap refresh, competitor check.

---

## 10. Risks & Mitigations

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Brand-name collision with bentoml/OpenLLM | High | High | Always use "OpenLLM Studio"; own branded modifiers; build strong brand anchors |
| Incumbents publish similar comparison pages first | Medium | High | Move fast on Phase 1–2; update comparison pages quarterly |
| Engineering bandwidth delays SSG/SSR | High | High | Use `react-snap` as a 1-week stopgap if full SSG slips |
| Low domain authority limits ranking | Medium | High | Focus on long-tail first; build backlinks via GitHub/dev community |
| Google delays indexing new pages | Medium | Medium | Submit sitemap, request indexing, build internal links |
| Content quality is thin or duplicate | Low | High | Enforce 500+ word minimum, unique angles, original screenshots |
| Vercel free tier bandwidth limits | Low | Low | Monitor usage; upgrade if traffic spikes |

---

## 11. Immediate Next Steps (This Week)

1. **Confirm SSG/SSR approach** with engineering and estimate build time.
2. **Verify Google Search Console** ownership for `openllm-studio.vercel.app`.
3. **Update `robots.txt`** to include the sitemap line.
4. **Draft titles/descriptions** for `/download`, `/pricing`, `/enterprise`, `/compare/ollama`, `/compare/lm-studio`, and `/coding-agent`.
5. **Create a `/docs/content` folder** or CMS structure for long-form guides.
6. **Schedule a weekly SEO standup** to track the roadmap.

---

## 12. Appendix A — Page Titles & Meta Descriptions (Draft)

| Page | Title (≤ 60 chars) | Meta Description (≤ 160 chars) |
|---|---|---|
| Home | OpenLLM Studio — Run Local LLMs Without the Hassle | Run LLMs locally with zero setup. OpenLLM Studio scans your hardware, recommends the best model, and runs it offline — free & open source. |
| Download | Download OpenLLM Studio — Free for Windows, Mac & Linux | Download OpenLLM Studio and run local LLMs in minutes. Auto-detects your GPU, recommends the best model, works fully offline. |
| Pricing | OpenLLM Studio Pricing — Free Hobby to Enterprise | Private LLM inference for individuals, teams, and enterprises. No per-token costs. Compare Hobby, Pro, Team, and Enterprise plans. |
| Compare Ollama | OpenLLM Studio vs Ollama (2026) — Full Comparison | No terminal, no setup. See how OpenLLM Studio compares to Ollama for GUI users, privacy, model support, and coding agents. |
| Compare LM Studio | OpenLLM Studio vs LM Studio (2026) — Which is Best? | Open-source alternative to LM Studio with a built-in coding agent. Compare privacy, pricing, model support, and ease of use. |
| Coding Agent | Local LLM Coding Agent — Autonomous Coding Offline | Run an autonomous coding agent entirely on your machine. No cloud, no API keys, no data leaks. Private AI coding with OpenLLM Studio. |
| Windows Guide | How to Run LLMs Locally on Windows (2026 Guide) | Step-by-step guide to running local LLMs on Windows with OpenLLM Studio. Auto GPU detection, one-click model download, fully offline. |
| Mac Guide | How to Run LLMs Locally on Mac (Apple Silicon & Intel) | Run LLMs locally on macOS with OpenLLM Studio. Metal acceleration, model recommendations, and offline chat in minutes. |
| Linux Guide | How to Run LLMs Locally on Linux (Ubuntu/Fedora/Arch) | Run local LLMs on Linux with OpenLLM Studio. CUDA/Vulkan support, one-click downloads, no terminal commands required. |

---

## 13. Appendix B — Schema Examples

### SoftwareApplication (Home / Download)

```json
{
  "@context": "https://schema.org",
  "@type": "SoftwareApplication",
  "name": "OpenLLM Studio",
  "applicationCategory": "DeveloperApplication",
  "operatingSystem": ["Windows", "macOS", "Linux"],
  "offers": {
    "@type": "Offer",
    "price": "0",
    "priceCurrency": "USD"
  },
  "description": "Run local LLMs without the hassle. Hardware scan, model wizard, Hugging Face integration, and autonomous coding agent.",
  "softwareVersion": "0.1.7",
  "aggregateRating": {
    "@type": "AggregateRating",
    "ratingValue": "4.8",
    "ratingCount": "120"
  }
}
```

### FAQPage (Comparison Page)

```json
{
  "@context": "https://schema.org",
  "@type": "FAQPage",
  "mainEntity": [
    {
      "@type": "Question",
      "name": "Is OpenLLM Studio free?",
      "acceptedAnswer": {
        "@type": "Answer",
        "text": "Yes. The Hobby tier is free and open source under the MIT license. Pro, Team, and Enterprise plans add advanced features."
      }
    }
  ]
}
```

---

## 14. Summary Checklist for Launch

- [ ] SSG or SSR implemented for all public routes
- [ ] Unique title/description/canonical on every route
- [ ] XML sitemap created and submitted to GSC
- [ ] `robots.txt` updated with `Sitemap:` directive
- [ ] Structured data added (SoftwareApplication, Organization, FAQ/HowTo)
- [ ] Real `<a href>` internal links implemented
- [ ] Google Search Console + GA4 installed
- [ ] `/download` page optimized for conversions
- [ ] `/compare/ollama` and `/compare/lm-studio` live
- [ ] `/coding-agent` page live
- [ ] First three OS guides published
- [ ] Backlinks added from GitHub README and Product Hunt
- [ ] 90-day KPI dashboard created

---

*End of document. Next action: review with stakeholders, confirm engineering approach, and begin Phase 1.*
