# Installing OpenLLM Studio on macOS

OpenLLM Studio is currently distributed as a free, open-source project. The macOS build is **ad-hoc signed** but **not notarized** (Apple notarization requires a paid Apple Developer account). This means your Mac will show a Gatekeeper warning the first time you open the app.

This is normal for self-built / community open-source Mac apps. Pick whichever workaround works for you.

## Workaround 1 — Right-click → Open (recommended)

1. Download the `.dmg` from the GitHub release page
2. Open the `.dmg` and drag **OpenLLM Studio** to `/Applications`
3. **Right-click** (or Control-click) the app in `/Applications`
4. Choose **Open** from the context menu
5. Click **Open** in the dialog that appears

macOS will remember your choice. From then on, double-click works normally.

## Workaround 2 — Remove the quarantine attribute

If Workaround 1 doesn't work (or you prefer the command line), open Terminal and run:

```bash
xattr -d com.apple.quarantine "/Applications/OpenLLM Studio.app"
```

Then launch the app normally. The `com.apple.quarantine` xattr is added by Safari/Chrome when you download the file — it triggers Gatekeeper. Removing it once tells macOS you've vetted the file.

## Workaround 3 — Build from source

If you have Xcode and Rust installed:

```bash
git clone https://github.com/Icecubesaad/OpenLLM-Studio
cd OpenLLM-Studio
npm install
npm run tauri build
```

The resulting `.app` in `src-tauri/target/release/bundle/macos/` will not have the quarantine xattr (you built it locally) and will open without warnings.

## Why isn't it notarized?

Apple notarization requires:

- A paid Apple Developer account ($99/year)
- A registered bundle ID
- An Apple-issued Developer ID signing certificate
- Submission to Apple's notary service over the internet

The OpenLLM Studio project is currently maintained without those resources. If you maintain a fork with an Apple Developer account, you can enable notarization by setting these GitHub Actions secrets:

- `APPLE_ID` — your Apple ID email
- `APPLE_PASSWORD` — an app-specific password from appleid.apple.com
- `APPLE_TEAM_ID` — your 10-character Apple Developer Team ID

The CI workflow at `.github/workflows/build.yml` will automatically notarize and staple the build when those secrets are present. See the `Notarize macOS .app` step.

## System requirements

- macOS 11.0 (Big Sur) or later
- Apple Silicon (M1/M2/M3/M4) or Intel
- ~200 MB disk space
- For local LLM inference, see [LLM runtime requirements](README.md)
