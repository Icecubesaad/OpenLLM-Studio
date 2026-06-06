# OpenLLM Studio — Cross-Platform Build Setup

> Zero-cost, unsigned builds for Windows, macOS (Intel + Apple Silicon), and Linux. No Apple Developer account or code signing required.

---

## What You Get

Pushing a git tag like `v0.1.0` triggers a GitHub Action that builds and uploads:

| Platform | Artifact | Format |
|----------|----------|--------|
| Windows | `.msi` installer | `x64` |
| macOS Apple Silicon | `.dmg` | `aarch64` (M1/M2/M3/M4) |
| macOS Intel | `.dmg` | `x86_64` |
| Linux | `.AppImage`, `.deb`, `.rpm` | `x64` |

All artifacts appear under the GitHub Release automatically.

---

## How to Trigger a Release

1. Update version in `package.json` and `src-tauri/Cargo.toml` if desired
2. Commit and push
3. Create and push a tag:

```bash
git tag v0.1.0
git push origin v0.1.0
```

GitHub Actions handles the rest. Go to **Actions → Release** to watch the build.

---

## Manual Build (Local)

### Prerequisites

- [Node.js 20+](https://nodejs.org/)
- [Rust](https://rustup.rs/)

### Windows

```powershell
npm install
npm run build:tauri
# Output: src-tauri/target/release/bundle/msi/*.msi
```

### macOS (Universal — Intel + Apple Silicon)

```bash
npm install
# Build for current architecture:
npm run build:tauri
# Or specify target:
npm run tauri -- build --target aarch64-apple-darwin
npm run tauri -- build --target x86_64-apple-darwin
```

### Linux (Ubuntu/Debian)

```bash
sudo apt-get update
sudo apt-get install -y libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf libssl-dev rpm

npm install
npm run build:tauri
# Output: src-tauri/target/release/bundle/appimage/*.AppImage
#         src-tauri/target/release/bundle/deb/*.deb
#         src-tauri/target/release/bundle/rpm/*.rpm
```

---

## What Was Already Set Up

The following were already configured in the repo:

- `.github/workflows/release.yml` — builds on Windows, macOS, Ubuntu runners
- `src-tauri/tauri.conf.json` — explicit targets: `msi`, `dmg`, `appimage`, `deb`, `rpm`
- macOS minimum version set to `11.0` (Big Sur)

---

## User Install Instructions (Put on Your Release Page)

### Windows

1. Download `OpenLLM Studio_x64.msi` or `OpenLLM Studio_x64_en-US.msi`
2. Double-click to install
3. If Windows Defender shows a warning, click **More info** → **Run anyway**

### macOS

1. Download the `.dmg` for your Mac:
   - **M1/M2/M3/M4 (Apple Silicon):** `OpenLLM Studio_aarch64.dmg`
   - **Intel Mac:** `OpenLLM Studio_x64.dmg`
2. Open the `.dmg` and drag the app to **Applications**
3. If Gatekeeper blocks it, right-click the app → **Open** → click **Open** again
   - Or go to **System Settings → Privacy & Security → Allow Anyway**

### Linux

**AppImage (works on any distro):**
```bash
chmod +x OpenLLM_Studio_x64.AppImage
./OpenLLM_Studio_x64.AppImage
```

**Debian/Ubuntu:**
```bash
sudo dpkg -i openllm-studio_x.x.x_amd64.deb
```

**Fedora/RHEL:**
```bash
sudo rpm -i openllm-studio-x.x.x-1.x86_64.rpm
```

---

## Future: Adding Code Signing (Optional, Later)

When you have funds, you can add signing without changing the build pipeline:

| Platform | Cost | Benefit |
|----------|------|---------|
| Windows | ~$70-200/yr (OV cert) or free via SignPath/Azure | Removes SmartScreen warning |
| macOS | $99/yr Apple Developer | Removes Gatekeeper block |
| Linux | Free (GPG) | Optional verification |

Until then, the above builds work fine. Just include the install instructions.
