# Monetization Plan — v3.0 (deferred from v2.0)

> **Status:** Planning only. v2.0 ships as MIT, free, with zero monetization.
> This document captures competitive research, the Pro tier spec, and the
> launch plan for v3.0 implementation. **No code should be written for this
> until v2.0 has hit the launch triggers defined below.**

---

## Why defer from v2.0

- v2.0 must establish product-market fit before charging for anything.
- PewDiePie's Odysseus (MIT, 55K stars in 72h, 110M-subscriber launch)
  just normalized "local AI = free" at consumer scale.
- Pre-PMF monetization damages brand and burns the conversion opportunity.
- Open source community is hostile to monetization that feels like a tax;
  deferring until there is clear demand is the lower-risk path.

### Launch triggers for v3.0 monetization work (any one of these)

- [ ] 5,000+ GitHub stars, **or**
- [ ] 2,000+ active monthly users, **or**
- [ ] 500+ Discord members, **or**
- [ ] Clear inbound signal: enterprise / team requests in issues or Discord

If none of these are hit, stay free. Do not launch Pro on hope.

---

## Competitive landscape (research data, Feb-Apr 2026)

### Local LLM desktop apps

| Tool | License | Monetization | Status |
|---|---|---|---|
| **Ollama** | MIT | Free forever, 169K stars | Infrastructure for other companies (Opera, Microsoft integrations); no app revenue |
| **LM Studio** | Proprietary, free for personal | **Paid for commercial / enterprise** ($40/seat/mo with SSO, admin controls) | Only one monetizing the desktop. 9-person team. Excludes Intel Macs |
| **GPT4All** | MIT | Free; **$17M Series A** | Monetizes via Nomic AI's commercial ecosystem, not the app |
| **Jan** | AGPL, bootstrapped | Free + extension marketplace | 4-person team in Ho Chi Minh, hybrid local + cloud, 300K+ monthly |
| **PewDiePie's Odysseus** | MIT | **Free forever, no business model** | 55K stars, 6,576 forks, 180 contributors. Sponsorship-driven, like most MIT projects |

**Signal:** every credible local-AI desktop app is free for personal use.
PewDiePie's launch hard-wired that expectation at consumer scale.

### AI coding agent market (the cash-cow segment)

| Tool | Pro | Team | Enterprise |
|---|---|---|---|
| Cursor | $20/mo | $40/user/mo | Custom (SSO, audit, etc.) |
| Windsurf | $20/mo | $40/seat/mo | Custom |
| GitHub Copilot | $10/mo | $39/mo | Custom |
| Bolt.new | $25/mo | $30/member | Custom |
| Claude Code | $20/mo (Max $100) | — | Custom |
| Replit Agent | $20/mo | $25/mo | Custom |

**$20/mo Pro / $40/mo Team is the established market standard.** Heavy users
pay $60-200/mo. The winners are all cloud-first; we are local-first.

### PewDiePie's effect — opportunity, not threat

- 110M-subscriber launch validated "local AI" as a category.
- Most new users will hit Odysseus's Docker setup wall within an hour.
- They will search "easier local AI" and find OpenLLM Studio
  (5MB installer, no Docker, no command line).
- Odysseus is a general workspace; we are an IDE for builders. Different user.
- **Ride the awareness wave. Do not compete on free.**

---

## Pricing

### Three tiers (recommended for v3.0 launch)

| | Free | **Pro** | Enterprise |
|---|---|---|---|
| **Price** | $0 | $20/seat/mo or $192/seat/yr | Custom (starts $50/seat/mo, typical ACV $30K+/yr) |
| **Billing** | — | Stripe, self-serve | Sales-led, annual contracts |
| **Target** | Individuals, OSS contributors | Power users, small teams | Mid-market, regulated industries |
| **Free trial** | — | 14 days, no card required | Pilot (30-60 days) |
| **Refund** | — | 30 days, no questions | Per contract |
| **Discounting** | — | 20% off annual; 50% off launch promo (first 100 seats) | Volume tiers at 25/50/100 seats |

### Why $20/mo

Matches Cursor Pro, Windsurf Pro, Bolt.new Pro, Copilot Pro, Replit Agent
Pro, Claude Code Pro. $20 is the "decision-free" price for SMBs (no
procurement required). Use round numbers: $20 / $40 / $100 / custom. Do not
do $19.99.

### Annual plan (lock-in lever)

- 20% off ($192/yr vs $240/yr monthly equivalent).
- Pushes users to commit, smooths MRR, reduces churn.
- Target: 70-80% of paid users on annual within 12 months.

---

## The Free vs Pro line

**Rule of thumb for new features:** "Can a user do this with no network
call to us?" → Free. Otherwise → Pro.

| Capability | Free | Pro |
|---|---|---|
| Local IDE (Monaco, file tree, search) | ✓ | ✓ |
| MCP marketplace (20 curated entries) | ✓ | ✓ |
| MCP install / edit / delete | ✓ | ✓ |
| Local model endpoints (Ollama, LM Studio, llama.cpp) | ✓ | ✓ |
| Agent panel (small + large model) | ✓ | ✓ |
| Vibecoding toolkit | ✓ | ✓ |
| **Single-user cloud sync** (settings, prompts across devices) | — | ✓ |
| **Team workspace** (shared MCP configs, shared prompts) | — | ✓ |
| **Hosted MCP proxy** (run MCPs in our cloud) | — | ✓ |
| **BYOK key vault** (encrypted team-shared API keys) | — | ✓ |
| **Audit log** (compliance trail) | — | ✓ |
| **Webhooks** (Slack, Linear, PagerDuty on events) | — | ✓ |
| **Verified MCP badge** (submit for security review) | see only | submit + see |
| **Priority support** (24h Discord response) | — | ✓ |
| **SSO / SAML** | — | Enterprise only |
| **RBAC** | — | Enterprise only |
| **On-prem** | — | Enterprise only |
| **99.9% SLA** | — | Enterprise only |

---

## MVP Pro features (~4 months total build)

These six ship together. The build order below assumes they are released as
a single Pro GA, not as incremental paywalls (incremental paywalls damage
trust — see Risks).

### 1. Single-user cloud sync
Your MCP configs, agent system prompts, model endpoints sync across all
your devices via your account. Multi-device, not team-shared. On-ramp to
team workspace.

- **Stack:** Supabase tables + RLS; debounced 2s sync on save; pull on
  app start; last-write-wins conflict resolution.
- **Build:** ~3 weeks.
- **Revenue:** does not drive conversion alone. Reduces friction for
  multi-device users. Table stakes.

### 2. Team workspace
Workspace object grouping users. Shared MCP configs and prompts. Member
roles (owner / member). Stripe subscription attached to workspace,
prorated on seat add/remove.

- **Data model:** `Workspace { id, members[], shared_mcp_configs[],
  shared_agent_prompts[], audit_log[], plan, stripe_subscription_id }`.
- **What syncs (read-only for members, edit for owners):** MCP server
  configs, curated agent prompts, project templates, favorite
  marketplace entries.
- **What does NOT sync (per-user privacy):** conversation history, local
  model endpoints, personal API keys (use BYOK vault instead).
- **Build:** ~6-8 weeks.
- **Revenue:** $20 × team size. Direct conversion driver.

### 3. BYOK (Bring Your Own Key) vault
Encrypted central storage for API keys (OpenAI, Anthropic, OpenRouter,
etc.). Reference keys by name in MCP config instead of pasting them
everywhere.

- **Reference syntax in MCP config:**
  ```json
  "env": { "GITHUB_TOKEN": "vault://github-team" }
  ```
- **Stack:** Supabase Vault (pgsodium) for encryption. Reference resolver
  in MCP config loader. UI for add / rotate / revoke / share.
- **Build:** ~2-3 weeks.
- **Revenue:** does not drive conversion alone. Necessary infrastructure
  for hosted MCP proxy.

### 4. Audit log
Append-only log of who did what, when, with what. Drives compliance
adoption (SOC 2, HIPAA, internal security review).

- **Events:** `agent.run`, `mcp.call_tool`, `mcp.install` /
  `mcp.uninstall` / `mcp.edit`, `vault.access`, `workspace.member_*`,
  `billing.event`.
- **UI:** filterable viewer (by user, action, date range). Export:
  JSON / CSV. Optional: SIEM webhook (Enterprise).
- **Build:** ~3-4 weeks.
- **Revenue:** sells to regulated industries. Required for SOC 2.

### 5. Webhooks
On configurable events, POST a signed payload to a user-provided URL.

- **Events:** `agent.completed` / `agent.failed`, `mcp.server.crashed` /
  `mcp.tool.failed`, `vault.key.rotated` / `vault.key.expiring`,
  `workspace.member_joined`.
- **Use cases:** agent finishes → post to Slack; MCP crashes → PagerDuty;
  key rotation reminder → email digest.
- **Stack:** webhook registry table, HMAC-SHA256 signing, exponential
  backoff retry (3 attempts), delivery log + redrive.
- **Build:** ~1 week.
- **Revenue:** low direct, high stickiness. Retention lever.

### 6. Priority support
Private Discord channel for Pro users. 24h response SLA. 1:1 onboarding
for first 30 days. Effectively free to provide (1 hr/day at <100 Pro
users). Pure retention lever — industry data shows it reduces churn by
30-50%.

- **Build:** ~1 day.

---

## Post-launch Pro features (after MVP Pro is proven)

### 7. Hosted MCP proxy — the moat
Run user MCP servers in our cloud instead of on the user's laptop.
Desktop client talks to our HTTPS endpoint, which spawns and manages
the MCP server process.

**Architecture:**
```
[OpenLLM Studio desktop client]
            ↓ HTTPS w/ short-lived JWT
[Cloudflare WAF + auth]
            ↓
[Proxy orchestrator] — Fly.io machines or Hetzner VMs
            ↓ spawns/manages
[User's MCP servers in isolated container]
            ↓ connects to
[Real APIs: GitHub, Slack, Postgres, ...]
```

**What the user uploads:** MCP server config (command, args, env), service
auth tokens (GitHub PAT, Slack token, DB URL). Optional Dockerfile for
custom MCPs (Phase 2).

**What we run:** per-workspace isolated container with their MCPs,
lifecycle manager (auto-restart on crash, exponential backoff), logs +
metrics, HTTPS endpoint with auth.

**Pricing (recommended as a separate product, not bundled in Pro):**
- $0.05/active-server-hour (~$36/mo for 24/7)
- $0.001/call after first 10K/mo
- 10 GB egress free, $0.09/GB after
- Estimated cost-per-team: $50-100/mo. Charge: $99-299/mo.
  **Gross margin 50-65%.**

**Build:** ~3-6 months for MVP.
- Phase 1 (3 months): single MCP server per workspace, stdio only, no
  Docker, basic auth.
- Phase 2 (2 months): multi-server, SSE transport, Docker support for
  custom MCPs.
- Phase 3 (2 months): scale to 1000+ workspaces, observability,
  autoscaling.

**Stack:** Fly.io machines (or Hetzner CX for cost), Cloudflare for
HTTPS + WAF + DDoS, Supabase for config + secrets, custom daemon in
Rust (reuse `McpManager` from the desktop app — same code, different
runtime).

**Revenue potential:** $99-299/mo per team. 50 teams = $5-15K MRR.
500 teams = $50-150K MRR. **Path to $1M+ ARR.**

### 8. Verified MCP badge
Free users see the badge. Pro users can submit their MCP for review.
We audit (security scan, README check, working-as-described test) and
add the badge. Renewal: badge expires in 12 months, must re-submit.

- **Build:** ~2 weeks code + ongoing review ops.
- **Revenue:** indirect. Increases marketplace trust, drives adoption.

### 9. Private MCP registry
Teams publish MCPs to their own private registry (visible only to their
workspace). Marketplace-style UI but team-scoped.

- **Build:** ~4 weeks.

### 10. Scheduled agent tasks
Cron-style "run this agent every morning at 9am" with notification on
completion.

- **Build:** ~3 weeks.

### 11. Hosted LLM routing
For teams that don't want to run Ollama on every dev's machine, route
LLM calls to a hosted gateway with failover, load balancing, and
observability. $0.50/M tokens (OpenRouter's margin).

- **Build:** ~3 months. Complex (load balancing, rate limit handling,
  multi-provider failover).
- **Build only if demand is clear.**

---

## Enterprise tier (sales-led, post-50 Pro teams)

Do not build these until you have 50+ Pro teams and a clear enterprise
inbound signal. Sales-led motion is a different job.

- **SSO / SAML / OIDC** — Google Workspace, Okta, Azure AD. The
  deal-closer for any company >50 employees.
- **RBAC** — who can install MCPs, who can run agents on prod data.
- **On-prem / VPC** — for regulated industries. Requires a real
  installer (we have one already, just need to bundle the team features).
- **99.9% SLA** — with credits for breach. Requires HA hosted infra.
- **Audit log export to SIEM** — Splunk, Datadog, Elastic.
- **Dedicated CSM** — a human who knows your team.
- **Custom contract terms** — payment terms (Net 30/60), MSA, BAA
  (HIPAA), DPA (GDPR).

**Sales motion:** self-serve Pro handles SMB. Inbound "we need SSO" →
enterprise tier. ACV target: $30-100K.

---

## Launch checklist

### Stage 0: pre-req blockers (must be true before Stage 1)

- [ ] **Budget confirmed:** $300-500/mo for Supabase + Stripe fees +
      hosting
- [ ] **Distribution signal:** 5K+ GitHub stars OR 2K+ active users
      OR 500+ Discord members
- [ ] **Founder time:** ~20 hrs/week for 4 months (build + launch +
      support)

### Stage 1: 4-6 weeks before launch (foundations)

- [ ] **Stripe:** create account, products, prices, customer portal,
      webhook handler
- [ ] **Supabase:** create project, design schema, set up Auth
      (email + Google OAuth), set up Vault, RLS policies
- [ ] **Cloudflare:** set up DNS, WAF, rate limiting
- [ ] **Backend service:** Node.js or Go API for billing webhooks,
      vault, audit log ingest
- [ ] **Desktop app changes:** paywall modal on Pro features, "Upgrade"
      button in settings, auth flow
- [ ] **Landing page:** pricing page, feature comparison, FAQ
- [ ] **Legal:** Privacy Policy, Terms of Service, DPA, Refund Policy,
      Subprocessor list
- [ ] **Discord:** create server, set up `#pro-support` private
      channel, role for Pro users
- [ ] **Annual plan** configured in Stripe (20% off)
- [ ] **Refund policy** documented (30 days, no questions)
- [ ] **Help docs:** first 10 articles (onboarding, billing, BYOK,
      team sync, webhooks, audit log, troubleshooting, FAQ, contact)

### Stage 2: 2-4 weeks before launch (beta)

- [ ] **Recruit 20-50 beta users** from existing community (email
      waitlist, Discord)
- [ ] **Daily standup** with top 5 active beta users (Discord thread)
- [ ] **Iterate** on top 3 friction points from beta feedback
- [ ] **Decide GA date** and lock it (do not slip)
- [ ] **Pricing page** final review with beta cohort
- [ ] **Press kit** ready (logo, screenshots, GIFs, one-pager)

### Stage 3: GA day

- [ ] **Product Hunt** post scheduled
- [ ] **Show HN** post drafted and scheduled
- [ ] **Waitlist email** blast
- [ ] **Twitter/X thread** (10-15 tweets with screenshots, GIFs, the
      PewDiePie contrast)
- [ ] **Subreddit posts** (r/LocalLLaMA, r/ClaudeAI, r/MCP, r/coding,
      r/opensource)
- [ ] **Hacker News** alternatives (/r/programming, /r/webdev)
- [ ] **50% off launch promo** (first 100 seats, code `LAUNCH50`)
- [ ] **README updated** with Pro badge + "Support us by going Pro"
      line
- [ ] **In-app banner** "Pro is live!" for 2 weeks

### Stage 4: post-launch (ongoing)

- [ ] **Weekly metrics review** (signups, conversion, churn, MRR,
      support tickets)
- [ ] **Monthly community call** (open Zoom, screen-share roadmap,
      take questions)
- [ ] **Quarterly roadmap** update (public Notion or GitHub Project)
- [ ] **Annual user survey** (NPS, feature requests, pricing feedback)
- [ ] **Churn interviews** (talk to every canceler in first 6 months)

---

## Metrics to track

### Funnel

| Metric | Target | Why |
|---|---|---|
| Free → Pro conversion | 2-4% | Industry standard for open-core |
| Trial → paid | 40-60% | 14-day trial is short |
| Activation (sign up → first MCP installed) | >60% | Below 40% = broken onboarding |
| TTV (time to first value) | <5 min | Above 10 min = huge drop-off |

### Revenue

| Metric | Target | Why |
|---|---|---|
| MRR | $5K by month 6, $30K by month 12 | Reasonable for indie open-core |
| ARPU | $22-25/mo | $20 price + annual prepay dilution |
| Annual plan % | 70-80% | Lock-in lever |
| LTV / CAC | >3 | Sustainable; below 1 is death |
| Net revenue retention | >100% | Expansion (seats added) > churn |

### Retention

| Metric | Target | Why |
|---|---|---|
| Monthly churn | <5% | Below this is good; above 8% is broken |
| DAU/MAU | >20% | Lower = users churning out |
| NPS | >40 | Good for B2B SaaS |

### Operational

| Metric | Target | Why |
|---|---|---|
| Support response time | <24h (Pro) | The SLA we promised |
| Stripe payment failure rate | <3% | Higher = card update UX is broken |
| P95 API latency | <500ms | User-facing |

---

## Risks & mitigations

| Risk | Mitigation |
|---|---|
| Free version feels crippled | Keep the **core** free (IDE, marketplace, agent, local models). Pro = cloud features only |
| Hosted MCP proxy is a money pit | Ship Pro without it first. Add hosted MCP 3-6 months later, only if team sync has traction |
| Stripe + Supabase + Cloudflare costs balloon | Cap team count in v3.0.0; raise prices if ARPU drops below $15 |
| Enterprise sales is a different job | Hire a sales engineer (or contract one) only after 50+ Pro teams. Do not try to do it yourself past $30K MRR |
| PewDiePie's Odysseus normalizes "free" | Position Pro as "team features", not "more features". Teams will pay; individuals will not |
| Open source community gets hostile to monetization | Communicate early, transparently. "Free is fully usable, Pro is for teams" is defensible when it is clear |
| Someone forks and builds a "Pro" version free | MIT allows this. It is a feature — it means the free version is what they ship. Compete on hosted/team value, not on code |
| Building takes too long and burns out the founder | Set a 4-month hard deadline. Ship Pro MVP, then iterate. Do not try to ship everything |
| Incremental paywalls damage trust | Ship all MVP Pro features together as one release (single paywall, not rolling gates) |
| Tauri author placeholder (`Your Name <your.email@example.com>`) | Set the real author before public Pro launch — required for legal documents and Stripe account verification |

---

## Open decisions (need answers before building)

These four are undecided. They are blocking work on Stages 1-2 of the
launch checklist.

1. **Can you fund the backend infra?** $300-500/mo is the floor. If not,
   the cheapest path is "Pro = sponsor-driven + BYOK only" (no team
   sync, no audit log, no webhooks). Just sell priority support and
   verified badge for $20/mo. Lower ceiling, no infra cost.
2. **Self-hosted Pro option?** Postiz does not have one. Dify does (free
   self-hosted, paid cloud). Adds significant support burden but
   captures a different audience. **Recommendation: no for v3.0.0.**
3. **Gated hosted MCP proxy behind Pro, or separate "Hosted MCP" product
   at $99+/mo?** **Recommendation: separate product**, since it has
   different unit economics (per-server-hour pricing) and you do not
   want to dilute the $20 Pro value prop.
4. **When to launch?** Hard rule: not before 5K stars OR 2K active users.
   Pre-PMF launch damages the brand and burns the conversion
   opportunity. Wait.

---

## Recommended build order

1. **Weeks 1-3:** Single-user cloud sync (low risk, proves infra)
2. **Weeks 4-10:** Team workspace (the wedge)
3. **Weeks 11-13:** BYOK vault (necessary infrastructure for proxy)
4. **Weeks 14-17:** Audit log (compliance)
5. **Weeks 18-19:** Webhooks (retention lever)
6. **Weeks 20-22:** Priority support, polish, beta
7. **Week 23:** GA launch
8. **Months 6-12:** Hosted MCP proxy (the moat)

**Total MVP:** ~6 months part-time, ~3 months full-time.

Ship all six MVP Pro features together as a single release. Do not gate
features individually behind rolling paywalls — that erodes trust.

---

## References

- **Competitor pricing (Feb 2026 source: pinklime.io):** Cursor Pro $20,
  Business $40; Windsurf Pro $20, Teams $40; Bolt.new Pro $25, Teams
  $30; GitHub Copilot free tier (2,000 completions/mo), Pro $10,
  Business $39.
- **Local LLM desktop comparison (Apr 2026 source: YouTube comparison
  videos):** LM Studio, Ollama, GPT4All, Jan — all use the same
  underlying inference engine, all have memory management problems, all
  have <12 person teams.
- **PewDiePie's Odysseus:** MIT, 55K stars in 72h, 6,576 forks, 180
  contributors, no direct monetization visible in repo.
- **Open source LLM licensing:** MIT and Apache 2.0 allow commercial
  use, modification, redistribution with no use-case restrictions and
  no obligation to open-source derivatives. Bespoke "open" licenses
  (Llama, etc.) have MAU / revenue thresholds and redistribution
  limits — read the actual text.
- **Hosted MCP proxy unit economics:** Modal-style margin, $0.05/hour
  per active server, $0.001/call after 10K/mo. Standard cloud pass-
  through pricing.

---

## Changelog for this document

- **v1 (2026-06-07):** Initial draft, created when deferring monetization
  from v2.0. Captures research, Pro tier spec, launch checklist, and
  open decisions. No code written.
