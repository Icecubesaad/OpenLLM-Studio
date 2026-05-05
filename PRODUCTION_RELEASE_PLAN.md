# OpenLLM Studio — Production Release Plan (macOS & Linux)

> Generated from Tauri v2 best practices, Apple notarization requirements, and Linux distribution standards.

---

## Executive Summary

The app is a **Tauri v2** desktop application targeting macOS (Intel + Apple Silicon) and Linux. This plan covers code signing, notarization, packaging, auto-updates, CI/CD, and security hardening required for production distribution.

**Current State:** The existing `release.yml` builds unsigned artifacts. macOS apps will show "damaged" warnings. Linux defaults to AppImage + deb. No auto-updater endpoint is configured.

---

## Phase 1: macOS Production Hardening

### 1.1 Apple Developer Account Setup
**Owner action required.**

- [ ] Enroll in [Apple Developer Program](https://developer.apple.com/) ($99/year)
- [ ] Create **Developer ID Application** certificate in Certificates, Identifiers & Profiles
- [ ] Download and install certificate to Keychain Access
- [ ] Export certificate as `.p12` with a strong password (needed for CI)
- [ ] Generate app-specific password at [appleid.apple.com](https://appleid.apple.com) → Security (for notarization)
- [ ] Note your **Team ID** (10-character string)

### 1.2 Create macOS Entitlements File
Create `src-tauri/Entitlements.plist`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.security.cs.allow-jit</key>
  <true/>
  <key>com.apple.security.cs.allow-unsigned-executable-memory</key>
  <true/>
  <key>com.apple.security.cs.allow-dyld-environment-variables</key>
  <true/>
  <key>com.apple.security.network.client</key>
  <true/>
  <key>com.apple.security.network.server</key>
  <true/>
</dict>
</plist>
```

### 1.3 Update `tauri.conf.json` for macOS Signing

```json
{
  "bundle": {
    "macOS": {
      "signingIdentity": "Developer ID Application: Your Name (TEAM_ID)",
      "entitlements": "./Entitlements.plist",
      "minimumSystemVersion": "11.0"
    }
  }
}
```

### 1.4 CI Secrets for macOS Notarization
Add to GitHub repository secrets:

| Secret | Value |
|--------|-------|
| `APPLE_CERTIFICATE` | Base64-encoded `.p12` file |
| `APPLE_CERTIFICATE_PASSWORD` | Password used when exporting `.p12` |
| `APPLE_ID` | Your Apple ID email |
| `APPLE_PASSWORD` | App-specific password |
| `APPLE_TEAM_ID` | 10-character Team ID |

### 1.5 Update `release.yml` for macOS Signing

Replace the macOS jobs block with:

```yaml
          - platform: macos-latest
            args: '--target aarch64-apple-darwin'
          - platform: macos-latest
            args: '--target x86_64-apple-darwin'
```

And add env vars to the `Build and release` step:

```yaml
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          TAURI_SIGNING_PRIVATE_KEY: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}
          TAURI_SIGNING_PRIVATE_KEY_PASSWORD: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD }}
          APPLE_CERTIFICATE: ${{ secrets.APPLE_CERTIFICATE }}
          APPLE_CERTIFICATE_PASSWORD: ${{ secrets.APPLE_CERTIFICATE_PASSWORD }}
          APPLE_ID: ${{ secrets.APPLE_ID }}
          APPLE_PASSWORD: ${{ secrets.APPLE_PASSWORD }}
          APPLE_TEAM_ID: ${{ secrets.APPLE_TEAM_ID }}
```

---

## Phase 2: Linux Production Packaging

### 2.1 Supported Target Formats
Tauri v2 natively builds:
- **AppImage** (universal, works on most distros)
- **deb** (Debian/Ubuntu)
- **RPM** (Fedora/RHEL) — requires `rpm` toolchain
- **Flatpak** — best for app stores (Flathub)

### 2.2 Enable RPM in CI
Add to Ubuntu job dependencies:

```yaml
      - name: Install dependencies (Ubuntu)
        if: matrix.platform == 'ubuntu-22.04'
        run: |
          sudo apt-get update
          sudo apt-get install -y libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf libssl-dev rpm
```

Update `tauri.conf.json` bundle targets:

```json
{
  "bundle": {
    "targets": ["appimage", "deb", "rpm"]
  }
}
```

### 2.3 AppImage Auto-Update Notes
- AppImage does NOT validate signatures internally
- Tauri updater creates a `.tar.gz` from the AppImage for updates
- Users must manually verify if you want signature validation via `appimage validate`
- Recommended: rely on Tauri's built-in updater signature verification instead

### 2.4 Linux Code Signing (Optional but Recommended)
Sign AppImage with GPG:

```bash
gpg --detach-sign --armor MyApp.AppImage
```

Publish public key on an authenticated channel. Add to CI if desired.

---

## Phase 3: Auto-Updater Setup

### 3.1 Install Tauri Updater Plugin

```bash
cd src-tauri
cargo add tauri-plugin-updater
```

Register in `lib.rs`:

```rust
.plugin(tauri_plugin_updater::Builder::default().build())
```

### 3.2 Configure Updater in `tauri.conf.json`

```json
{
  "plugins": {
    "updater": {
      "active": true,
      "endpoints": [
        "https://api.github.com/repos/YOUR_ORG/openllm-studio/releases/latest"
      ],
      "pubkey": "YOUR_ED25519_PUBLIC_KEY",
      "windows": {
        "installMode": "basicUi"
      }
    }
  }
}
```

### 3.3 Generate Updater Keypair

```bash
npx @tauri-apps/cli signer generate
```

- Add private key + password to GitHub secrets (`TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`)
- Add public key to `tauri.conf.json` as `pubkey`

### 3.4 Frontend Update Check (Optional)
Add a menu item or settings panel that calls:

```typescript
import { check } from '@tauri-apps/plugin-updater';
const update = await check();
if (update) {
  await update.downloadAndInstall();
}
```

---

## Phase 4: CI/CD Pipeline Improvements

### 4.1 Complete Updated `release.yml`

```yaml
name: Release
on:
  push:
    tags:
      - 'v*'

jobs:
  release:
    permissions:
      contents: write
    strategy:
      fail-fast: false
      matrix:
        include:
          - platform: windows-latest
            args: ''
          - platform: macos-latest
            args: '--target aarch64-apple-darwin'
          - platform: macos-latest
            args: '--target x86_64-apple-darwin'
          - platform: ubuntu-22.04
            args: ''

    runs-on: ${{ matrix.platform }}
    steps:
      - uses: actions/checkout@v4

      - name: Install Rust stable
        uses: dtolnay/rust-toolchain@stable
        with:
          targets: ${{ matrix.platform == 'macos-latest' && 'aarch64-apple-darwin,x86_64-apple-darwin' || '' }}

      - name: Install dependencies (Ubuntu)
        if: matrix.platform == 'ubuntu-22.04'
        run: |
          sudo apt-get update
          sudo apt-get install -y libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf libssl-dev rpm

      - name: Setup Node
        uses: actions/setup-node@v4
        with:
          node-version: 20

      - name: Install frontend dependencies
        run: npm install

      - name: Build and release
        uses: tauri-apps/tauri-action@v0
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          TAURI_SIGNING_PRIVATE_KEY: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}
          TAURI_SIGNING_PRIVATE_KEY_PASSWORD: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD }}
          APPLE_CERTIFICATE: ${{ secrets.APPLE_CERTIFICATE }}
          APPLE_CERTIFICATE_PASSWORD: ${{ secrets.APPLE_CERTIFICATE_PASSWORD }}
          APPLE_ID: ${{ secrets.APPLE_ID }}
          APPLE_PASSWORD: ${{ secrets.APPLE_PASSWORD }}
          APPLE_TEAM_ID: ${{ secrets.APPLE_TEAM_ID }}
        with:
          tagName: ${{ github.ref_name }}
          releaseName: 'OpenLLM Studio ${{ github.ref_name }}'
          releaseBody: 'See the assets to download and install this version.'
          releaseDraft: true
          prerelease: false
          args: ${{ matrix.args }}
```

### 4.2 Versioning Strategy
- Use [Semantic Versioning](https://semver.org/): `v0.1.0`, `v0.2.0`, etc.
- Tag pushes trigger the release workflow automatically
- Keep `releaseDraft: true` until you manually verify artifacts, then publish

---

## Phase 5: Security & Compliance

### 5.1 Content Security Policy (CSP)
Current config has `"csp": null`. For production, set a restrictive CSP in `tauri.conf.json`:

```json
{
  "app": {
    "security": {
      "csp": "default-src 'self'; connect-src 'self' https://api.github.com https://huggingface.co https://*.cloudflare.com; img-src 'self' https: data:; style-src 'self' 'unsafe-inline'"
    }
  }
}
```

### 5.2 Capability Review
Review `src-tauri/capabilities/default.json` and `desktop.json`. Remove any unused permissions before release.

### 5.3 Rust Audit
Run periodically:

```bash
cd src-tauri
cargo audit
```

---

## Phase 6: Metadata & App Store Assets

### 6.1 Fix Placeholder Metadata in `Cargo.toml`

```toml
[package]
authors = ["Your Name <you@example.com>"]
```
→ Replace with real author info.

### 6.2 Fix Placeholder Metadata in `package.json`

```json
"author": "Your Name"
```
→ Replace with real author/organization.

### 6.3 Icon Checklist
Verify `src-tauri/icons/` contains:
- [ ] `32x32.png`
- [ ] `128x128.png`
- [ ] `128x128@2x.png` (Retina)
- [ ] `icon.icns` (macOS bundle)
- [ ] `icon.ico` (Windows)
- [ ] `icon.png` (Linux, optional but recommended)

### 6.4 macOS `.icns` Quality
Ensure `icon.icns` includes at least:
- 16x16, 32x32, 128x128, 256x256, 512x512, 1024x1024

---

## Phase 7: Testing Before Release

### 7.1 macOS Testing Checklist
- [ ] Build `tauri build --target aarch64-apple-darwin` on Apple Silicon Mac
- [ ] Build `tauri build --target x86_64-apple-darwin` on Intel Mac (or use Rosetta)
- [ ] Verify app opens without Gatekeeper warning on a **fresh macOS install**
- [ ] Test on macOS 11 (Big Sur) minimum if set as `minimumSystemVersion`
- [ ] Verify tray icon, window controls, and file dialogs work
- [ ] Test auto-update flow end-to-end

### 7.2 Linux Testing Checklist
- [ ] Test `.deb` on Ubuntu 22.04/24.04
- [ ] Test `.rpm` on Fedora 40+
- [ ] Test `.AppImage` on Arch, Pop!_OS, and a clean Ubuntu VM
- [ ] Verify system tray works under Wayland and X11
- [ ] Test file picker, hardware detection, and model download flows

### 7.3 Smoke Test Matrix
| Feature | macOS | Linux |
|---------|-------|-------|
| Install & Launch | ☐ | ☐ |
| System Tray | ☐ | ☐ |
| Hardware Detection | ☐ | ☐ |
| Model Download | ☐ | ☐ |
| Chat Inference | ☐ | ☐ |
| Terminal | ☐ | ☐ |
| File Watcher | ☐ | ☐ |
| Auto-Update | ☐ | ☐ |

---

## Phase 8: Distribution Channels (Post-Release)

### 8.1 macOS
- [ ] GitHub Releases (primary)
- [ ] Homebrew tap (optional but recommended)
- [ ] Direct website download with DMG

### 8.2 Linux
- [ ] GitHub Releases (primary)
- [ ] Flathub submission (Flatpak)
- [ ] AUR package (community maintained)

---

## Quick Reference: Secret Requirements

| Secret Name | Platform | Description |
|-------------|----------|-------------|
| `GITHUB_TOKEN` | All | Auto-provided by GitHub Actions |
| `TAURI_SIGNING_PRIVATE_KEY` | All | Ed25519 private key for updater |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | All | Password for updater key |
| `APPLE_CERTIFICATE` | macOS | Base64 `.p12` Developer ID cert |
| `APPLE_CERTIFICATE_PASSWORD` | macOS | `.p12` export password |
| `APPLE_ID` | macOS | Apple ID email |
| `APPLE_PASSWORD` | macOS | App-specific password |
| `APPLE_TEAM_ID` | macOS | 10-char Team ID |

---

## Timeline Estimate

| Phase | Effort | Blockers |
|-------|--------|----------|
| Phase 1: macOS Signing | 2-3 days | Apple Developer enrollment (up to 48h) |
| Phase 2: Linux Packaging | 1 day | None |
| Phase 3: Auto-Updater | 1-2 days | None |
| Phase 4: CI/CD | 1 day | Secrets must be configured first |
| Phase 5: Security | 0.5 day | None |
| Phase 6: Metadata | 0.5 day | None |
| Phase 7: Testing | 2-3 days | Access to macOS & Linux machines |
| **Total** | **~1-2 weeks** | Apple Developer enrollment |

---

## Next Immediate Actions

1. **Today:** Replace placeholder author metadata in `Cargo.toml` and `package.json`
2. **Today:** Add CSP to `tauri.conf.json`
3. **Today:** Create `src-tauri/Entitlements.plist`
4. **This week:** Enroll in Apple Developer Program
5. **This week:** Generate Tauri updater keypair and add to secrets
6. **After Apple approval:** Configure CI secrets and run first signed release
