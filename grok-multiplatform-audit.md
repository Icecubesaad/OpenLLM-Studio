# Grok multi-platform audit: Windows, macOS, Linux

**Date:** 2026-07-09  
**Status:** Audit + release checklist (living document)  
**Scope:** OpenLLM Studio desktop app (Tauri 2 + React). Exclude `zcode/`.  
**Version under review:** `0.1.7` (`package.json` / `tauri.conf.json`)  
**Related:** `grok-mcp-skills-plan.md`, `grok-identified-gaps.md`, `docs/MAC_INSTALL.md`

---

## 1. Executive verdict

| Platform | Build in CI | Dev-ready | Public beta | Polished 1.0 |
|----------|-------------|-----------|-------------|--------------|
| **Windows** | Yes (`windows-latest` → MSI) | **Strong** | **Yes** (best foot forward) | Not yet (signing/reputation) |
| **macOS** | Yes (Intel + Apple Silicon DMG) | Yes | **Conditional** (Gatekeeper) | **No** without notarization |
| **Linux** | Yes (Ubuntu 22.04 → AppImage + deb) | Yes | **Yes** (technical users) | Not yet (distro/WebKit matrix) |

**Overall:** The app is **architected and CI-wired for three platforms**. It is **not fully proven** as a simultaneous polished public release on all three until packaging trust (esp. macOS), local-runtime matrix, MCP host tools, and a real QA pass complete.

**Ship recommendation:**

1. **Windows public beta** — primary.
2. **Linux beta** (AppImage) — secondary, document deps.
3. **macOS beta** only with clear Gatekeeper UX **or** Apple notarization.

---

## 2. Build & distribution inventory

### 2.1 CI (`.github/workflows/release.yml`)

| Runner | Targets / artifacts (expected) |
|--------|--------------------------------|
| `windows-latest` | MSI under `src-tauri/target/release/bundle/msi/` |
| `macos-latest` | `aarch64-apple-darwin` DMG |
| `macos-latest` | `x86_64-apple-darwin` DMG |
| `ubuntu-22.04` | AppImage + deb |

Notes:

- `fail-fast: false` — one OS can fail without canceling others.
- Uses `tauri-apps/tauri-action@v0` with draft GitHub releases.
- Requires `RELEASE_TOKEN` secret.
- Ubuntu installs WebKitGTK 4.1 and related native deps.

### 2.2 `tauri.conf.json`

| Setting | Value | Implication |
|---------|-------|-------------|
| `bundle.targets` | `"all"` | All platform bundles when built on each OS |
| `macOS.signingIdentity` | `"-"` | Ad-hoc sign only |
| `macOS.entitlements` | `entitlements.plist` | Present |
| `macOS.minimumSystemVersion` | `11.0` | Big Sur+ |
| `resources` | `[]` | No bundled llama/MCP binaries in app resources |
| Window decorations | `false` | Custom title bar — verify traffic lights / drag regions on Mac |

### 2.3 Installer / trust story

| Platform | Trust issue | Mitigation today | Gap |
|----------|-------------|------------------|-----|
| **Windows** | SmartScreen “unknown publisher” | None / user clicks More info | Code signing cert recommended |
| **macOS** | Gatekeeper blocks ad-hoc DMG | `docs/MAC_INSTALL.md` (right-click Open, `xattr`) | Notarization + Developer ID |
| **Linux** | No universal trust model | AppImage executable bit; deb via apt local | Document checksums; optional cosign later |

---

## 3. Platform capability matrix (code-level)

### 3.1 Core app

| Capability | Windows | macOS | Linux | Notes |
|------------|---------|-------|-------|-------|
| Tauri shell / window | Yes | Yes | Yes | Custom chrome: test maximize/fullscreen |
| SQLite (sessions, agent messages) | Yes | Yes | Yes | Path via app data; watch OneDrive/synced dirs on Windows |
| File dialogs | Yes | Yes | Yes | plugin-dialog |
| GPU / RAM detection | Implemented | Implemented | Implemented | `hardware.rs` branches per OS |
| Local model binaries | On-demand fetch | On-demand (Metal) | On-demand (CUDA/Vulkan) | **Not verified per-arch in this audit** — high risk |
| Terminal / PTY | portable-pty | portable-pty | portable-pty | Shell defaults differ (PowerShell vs zsh vs bash) |
| Agent path rules | Forward-slash relative | Same | Same | Absolute Windows paths rejected by design — good |
| Git tools | Needs `git` on PATH | Same | Same | Document install |
| Custom title bar | Frameless | Frameless | Frameless | macOS traffic light inset needs visual QA |

### 3.2 Agent loop

| Capability | Windows | macOS | Linux | Risk |
|------------|---------|-------|-------|------|
| Shell commands | PowerShell-aware prompts (`;` not `&&`) | bash/zsh | bash | Agent still sometimes emits Unix-only commands |
| Process tools | CREATE_NO_WINDOW for hidden spawns | No window flags | No window flags | OK |
| File watch / search | Yes | Yes | Yes | Watcher limits on large trees |
| Checkpoints | git-based | git-based | git-based | Dirty repo `git add -A` danger (product gap, all OS) |

### 3.3 MCP

| Capability | Windows | macOS | Linux | Risk |
|------------|---------|-------|-------|------|
| stdio spawn | Special-case `npx` + cmd `/c` | PATH-based | PATH-based | **npx/node must be installed** |
| CREATE_NO_WINDOW | Yes | N/A | N/A | Good |
| SSE remote | Code present | Same | Same | Incomplete protocol — all OS |
| Marketplace preflight | Weak | Weak | Weak | Same failure mode: missing runtime |

See `grok-mcp-skills-plan.md` for MCP hardening plan.

### 3.4 Skills (current — broken cross-product)

| Capability | Windows | macOS | Linux | Risk |
|------------|---------|-------|-------|------|
| Agent discovery `.openllm/skills` | Yes | Yes | Yes | OK if files exist |
| UI panel `.kimchi/skills` | Path works if folder exists | Same | Same | **Agent still ignores kimchi** |
| Vendor path `/usr/local/share/kimchi/...` | **Broken / nonsense** | Maybe if manually installed | Maybe | **Must remove** |
| Global Hermes skills | `%LOCALAPPDATA%/hermes/skills` | `~/.local/share/hermes/skills` | Same | Wrong default brand |
| OpenLLM global skills | **Not canonical yet** | Same | Same | Plan: `openllm/skills` under data dir |

Skills fixes are specified in `grok-mcp-skills-plan.md` — **block Skills marketing until S0 lands**.

---

## 4. Per-platform deep dive

### 4.1 Windows

**Strengths**

- Primary development platform in this repo’s context.
- MSI artifact path in release workflow.
- MCP spawn mitigations for `npx` NotFound.
- Agent system prompt includes PowerShell constraints.
- Path normalization for drive letters (`C:` vs `c:`) in projects/sessions.

**Gaps / QA focus**

| # | Issue | Severity | Action |
|---|--------|----------|--------|
| W1 | SmartScreen unsigned binary | High for consumers | EV/OV code signing long-term; beta: document “More info → Run anyway” |
| W2 | OneDrive / Desktop paths | Medium | Test workspace under `OneDrive\Documents\…` (this user’s layout) |
| W3 | Defender locking model downloads | Medium | Retry UI; exclude path docs |
| W4 | Long paths / non-ASCII usernames | Medium | Test `\\?\` edge and Unicode folders |
| W5 | GPU CUDA vs Vulkan binary fetch | High for local LLM | Manual matrix: NVIDIA / AMD / iGPU |
| W6 | Git Bash vs PowerShell as default shell | Medium | Detect shell; keep PowerShell-first prompts |
| W7 | MCP `pnpm`/`bun` shims | Low–Med | Document Node LTS install |

**Windows beta go/no-go**

- GO if: install MSI → open project → agent edit → reopen session history; one MCP stdio server with Node installed; local *or* cloud model works.

### 4.2 macOS

**Strengths**

- Dual-arch release matrix (Intel + Apple Silicon).
- Entitlements file present.
- Metal path in hardware/runtime story.
- Ad-hoc sign configured for distribution builds.

**Gaps / QA focus**

| # | Issue | Severity | Action |
|---|--------|----------|--------|
| M1 | **Not notarized** | **Critical for non-dev users** | Apple Developer ID + notarization pipeline in CI |
| M2 | Gatekeeper first launch | High | In-app first-run copy + keep `MAC_INSTALL.md` |
| M3 | Frameless window traffic lights | Medium | Visual QA: padding, drag region, fullscreen |
| M4 | Hardened runtime / entitlements vs PTY/MCP child processes | Medium | Test spawn npx/node under Gatekeeper |
| M5 | Metal llama binary download | High for local LLM | Manual Apple Silicon + Intel |
| M6 | App Translocation / quarantine | Medium | Document drag-to-Applications |
| M7 | Skills vendor path Unix absolute | High until removed | Part of Skills S0 |

**macOS beta go/no-go**

- CONDITIONAL GO for technical users with Gatekeeper workaround documented **in installer UI**, not only a markdown file.
- NO-GO for mass consumer “download and double-click” until notarized.

### 4.3 Linux

**Strengths**

- AppImage + deb in CI.
- WebKitGTK deps explicit in workflow.
- Standard PATH for `npx`/`python3`/`git`.

**Gaps / QA focus**

| # | Issue | Severity | Action |
|---|--------|----------|--------|
| L1 | Distro drift (Ubuntu 22.04 vs Fedora/Arch) | High | Official support list: Ubuntu 22.04/24.04 first |
| L2 | Wayland vs X11 windowing | Medium | Test both; frameless drag |
| L3 | AppImage FUSE / sandbox | Medium | Document extract/run options |
| L4 | GPU (NVIDIA proprietary vs Mesa Vulkan) | High for local LLM | Document; test one NVIDIA + one AMD if possible |
| L5 | `libwebkit2gtk` version mismatch | High | Pin docs to CI-tested stack |
| L6 | Desktop entry / icon for deb | Medium | Verify post-install launcher |
| L7 | Headless CI can’t replace manual GPU tests | — | Manual QA required |

**Linux beta go/no-go**

- GO for AppImage on Ubuntu 22.04/24.04 with cloud models.
- Local GPU acceleration: GO only after one successful binary path test.

---

## 5. Shared cross-platform risks (all OS)

| # | Risk | Why | Mitigation |
|---|------|-----|------------|
| A1 | Local inference binaries not in `bundle.resources` | First run network fetch; fails offline | Offline pack optional; retry + checksum |
| A2 | Agent 32K context floor | Same on all OS | Per-model windows (product backlog) |
| A3 | Skills kimchi split | Agent ≠ UI | **S0 in mcp-skills plan — required** |
| A4 | MCP stdio line protocol | Hang on noisy servers | Framing fix (M0) |
| A5 | No automated multi-OS agent e2e in CI | Only unit tests locally | Add smoke job or checklist |
| A6 | Session DB on synced folders | Corruption risk | Prefer app-data DB (already); warn if workspace is synced |
| A7 | Unsigned updates | Supply-chain | Signed updates when certs exist |
| A8 | Terminal shell detection wrong | Agent emits bad shell syntax | Environment capture + shell-specific hints |

---

## 6. Multi-platform QA checklist (manual)

Run on **Windows 11**, **macOS 13+ (Apple Silicon preferred)**, **Ubuntu 24.04** (or 22.04).

### 6.1 Install & launch

| Step | Win | Mac | Linux | Pass? |
|------|-----|-----|-------|-------|
| Install from release artifact | MSI | DMG → Applications | AppImage/deb | |
| First launch succeeds | | Gatekeeper path | chmod +x AppImage | |
| App icon / about version `0.1.7` | | | | |
| Create/open project folder | | | | |
| No crash on empty workspace | | | | |

### 6.2 Models

| Step | Win | Mac | Linux | Pass? |
|------|-----|-----|-------|-------|
| Cloud model (OpenRouter/Claude/OpenAI) chat | | | | |
| List/download one small GGUF (optional) | | | | |
| Load model / hardware info non-empty | | | | |
| Agent run with cloud model completes tool call | | | | |

### 6.3 Agent correctness (post-gapfix)

| Step | Win | Mac | Linux | Pass? |
|------|-----|-----|-------|-------|
| Agent creates/edits a file | | | | |
| Reopen app → session history intact, **no duplicates** | | | | |
| Multi-turn “continue” keeps tool context | | | | |
| Approval **readonly** blocks writes | | | | |
| Approval **auto** skips prompts | | | | |
| Stop mid-run → no zombie processes | | | | |

### 6.4 MCP (requires Node 20+)

| Step | Win | Mac | Linux | Pass? |
|------|-----|-----|-------|-------|
| Install marketplace server needing `npx` | | | | |
| Start server → tools listed | | | | |
| Agent calls MCP tool successfully | | | | |
| Stop server → status updates | | | | |
| Missing Node → readable error | | | | |

### 6.5 Skills (after S0 — do not ship Skills UI before)

| Step | Win | Mac | Linux | Pass? |
|------|-----|-----|-------|-------|
| Create `.openllm/skills/demo/SKILL.md` | | | | |
| Appears in Skills panel | | | | |
| Agent `skill` tool returns content | | | | |
| Disable persists after restart | | | | |
| Import from folder works | | | | |
| No `kimchi` path in UI | | | | |

### 6.6 Shell / paths

| Step | Win | Mac | Linux | Pass? |
|------|-----|-----|-------|-------|
| `run_command` echo hello | | | | |
| Paths with spaces in workspace | | | | |
| Git status on real repo | | | | |

---

## 7. Automated test / CI recommendations

| Job | Platforms | What |
|-----|-----------|------|
| `unit` | Ubuntu (fast) | Existing Vitest + Rust tests |
| `build` | Matrix Win/Mac/Linux | Compile only (PR) |
| `mcp-mock` | Matrix | Spawn fixture MCP server; tools/list + call |
| `skills-fs` | Matrix | Write temp skill; discoverSkills |
| `release` | Tag only | Current release.yml + optional notarize step |

**Note:** Full GPU/local llama e2e cannot be cheaply automated; keep as release-manual.

---

## 8. Release readiness scorecard

| Area | Score | Comment |
|------|------:|---------|
| Windows engineering | 8/10 | Strongest |
| macOS engineering | 6/10 | Build OK; trust story weak |
| Linux engineering | 7/10 | Build OK; distro matrix thin |
| Agent core (post-fix) | 7.5/10 | Beta-ready |
| MCP | 6/10 | Beta with Node; not hardened |
| Skills | 3/10 until S0 | **Do not market** |
| Docs / first-run | 5/10 | Mac Gatekeeper only in md |
| **Multi-OS public 1.0** | **5/10** | Need notarization + QA matrix + Skills/MCP S0/M0 |

---

## 9. Recommended release plan by platform

### Phase R0 — Internal dogfood (now)

- Windows primary.
- Skills: either hide panel or ship S0 first.
- MCP: optional, Node documented.

### Phase R1 — Public beta

| Platform | When | Messaging |
|----------|------|-----------|
| Windows | After checklist 6.1–6.3 green | “Beta for Windows” |
| Linux AppImage | Same + Ubuntu smoke | “Beta for Ubuntu 22.04/24.04” |
| macOS | After Gatekeeper in-app help **or** notarize | “Beta — see open instructions” |

### Phase R2 — Multi-OS 1.0

- [ ] Apple notarization in CI
- [ ] Windows code signing
- [ ] Skills S0+S1 + MCP M0+M1
- [ ] Full section 6 checklist green on all three
- [ ] Local model path verified on at least one GPU config per OS family
- [x] Fast PR compile gate (`.github/workflows/pr-check.yml`: `cargo check` + `npm run build` on Win/Ubuntu/macOS, secrets-free)

---

## 10. Immediate action list (ordered)

1. **Skills S0** — remove kimchi; `.openllm/skills` only (`grok-mcp-skills-plan.md`).  
2. **Run section 6 checklist on Windows** (this machine) and log results into this file.  
3. **macOS:** decide notarize budget vs “power user only” messaging.  
4. **MCP M0:** stdio framing + stderr logs before marketing MCP.  
5. **Document** Node/Git/GPU prerequisites per OS in website + first-run.  
6. **Add** optional CI job: build matrix on PR (compile-only) to catch platform breakages early. ✅ (`.github/workflows/pr-check.yml`: `cargo check` + `npm run build` on Win/Ubuntu/macOS, secrets-free)

---

## 11. Appendix — key code / config references

| Area | Location |
|------|----------|
| Release matrix | `.github/workflows/release.yml` |
| Bundle / Mac sign | `src-tauri/tauri.conf.json` |
| Mac Gatekeeper docs | `docs/MAC_INSTALL.md` |
| Hardware OS branches | `src-tauri/src/hardware.rs` |
| MCP spawn Windows | `src-tauri/src/mcp/transport.rs` |
| Skills (agent) | `src/lib/coding/skills.ts` |
| Skills (UI kimchi) | `src/components/AgentTab/SkillsPanel.tsx` |
| Skills backend hermes/kimchi | `src-tauri/src/skills_commands.rs` |
| Agent path / PowerShell | `src/lib/coding/agentConstants.ts` / prompts |

---

## 12. Sign-off template (fill per release)

```
Release tag: v____
Date: ____
Windows checklist: PASS / FAIL (tester: ____)
macOS checklist:   PASS / FAIL (tester: ____)  notarized: Y/N
Linux checklist:   PASS / FAIL (tester: ____)  distro: ____
Skills S0 complete: Y/N
MCP M0 complete: Y/N
Known issues shipped: ____
```
