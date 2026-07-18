#!/usr/bin/env bash
#
# Package OpenLLM Studio RPC worker installers for Linux (.deb), macOS (.pkg),
# and Windows (.msi source).
#
# Usage:
#   ./package-workers.sh [version]
#
# Outputs:
#   dist/openllm-rpc-worker-<version>.deb
#   dist/openllm-rpc-worker-<version>.pkg/  (macOS package bundle)
#   dist/openllm-rpc-worker-<version>.wxs   (WiX source for .msi)
#   dist/openllm-rpc-worker-<version>.msi   (placeholder, build with WiX on Windows)

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
VERSION="${1:-0.1.0}"
DIST_DIR="${PROJECT_ROOT}/dist"
PKG_NAME="openllm-rpc-worker-${VERSION}"

mkdir -p "${DIST_DIR}"

echo "[package-workers] Building packages for version ${VERSION} ..."

# ---------------------------------------------------------------------------
# Debian .deb package
# ---------------------------------------------------------------------------
build_deb() {
    # Build on a native Linux filesystem if possible to avoid permission
    # issues on Windows-mounted drives (e.g., /mnt/c with 777 mode).
    local work
    work="$(mktemp -d /tmp/openllm-rpc-worker-deb.XXXXXX)"
    rm -rf "${work}"
    mkdir -p "${work}/DEBIAN"
    mkdir -p "${work}/opt/openllm-rpc-worker"
    mkdir -p "${work}/lib/systemd/system"

    cat > "${work}/DEBIAN/control" <<EOF
Package: openllm-rpc-worker
Version: ${VERSION}
Section: misc
Priority: optional
Architecture: amd64
Maintainer: OpenLLM Studio <ops@openllm.studio>
Description: Distributed GPU RPC worker for OpenLLM Studio
 Runs llama.cpp rpc-server as a systemd service with LAN auth.
EOF

    cp "${SCRIPT_DIR}/install-rpc-worker.sh" "${work}/opt/openllm-rpc-worker/"
    cp -r "${PROJECT_ROOT}/runtime-binaries" "${work}/opt/openllm-rpc-worker/"
    # Force sane permissions; Windows-mounted filesystems may expose 777.
    chmod -R u+rwX,go+rX,go-w "${work}"

    cat > "${work}/lib/systemd/system/openllm-rpc-worker.service" <<EOF
[Unit]
Description=OpenLLM Studio RPC worker
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/openllm-rpc-worker
# Fail fast if the binary has not been downloaded yet. On first start the
# administrator must run /opt/openllm-rpc-worker/install-rpc-worker.sh linux-cuda
# (or the equivalent backend). This keeps the .deb install step non-interactive
# and safe for CI environments.
ExecStartPre=/opt/openllm-rpc-worker/install-rpc-worker.sh linux-cuda --check
ExecStart=/opt/openllm-rpc-worker/runtime-binaries/linux-cuda/b10066/rpc-server --host 0.0.0.0 --port 50052
Restart=always
RestartSec=5
Environment="OPENLLM_RPC_TOKEN=%AUTO%"

[Install]
WantedBy=multi-user.target
EOF

    cat > "${work}/DEBIAN/postinst" <<'EOF'
#!/bin/sh
set -e
# Do not download binaries during package install: many CI/package systems have
# no network or run as root without a home directory. The admin downloads once
# with /opt/openllm-rpc-worker/install-rpc-worker.sh linux-cuda before starting.
systemctl daemon-reload
systemctl enable openllm-rpc-worker.service || true
EOF
    chmod 0755 "${work}/DEBIAN/postinst"

    if command -v dpkg-deb >/dev/null 2>&1; then
        dpkg-deb --build "${work}" "${DIST_DIR}/${PKG_NAME}.deb" >/dev/null
    else
        # Fallback: assemble a minimal .deb with ar + tar.
        local deb="${DIST_DIR}/${PKG_NAME}.deb"
        echo "2.0" > "${work}/debian-binary"
        (
            cd "${work}/DEBIAN"
            tar -czf "${work}/control.tar.gz" .
        )
        (
            cd "${work}"
            tar -czf "${work}/data.tar.gz" --exclude=DEBIAN --exclude=debian-binary --exclude=control.tar.gz --exclude=data.tar.gz .
        )
        ar r "${deb}" "${work}/debian-binary" "${work}/control.tar.gz" "${work}/data.tar.gz" >/dev/null
    fi

    rm -rf "${work}"
    echo "[package-workers] Created ${DIST_DIR}/${PKG_NAME}.deb"
}

# ---------------------------------------------------------------------------
# macOS .pkg bundle (source structure; build on macOS with pkgbuild/productbuild)
# ---------------------------------------------------------------------------
build_pkg() {
    local pkg_root="${DIST_DIR}/${PKG_NAME}.pkg"
    rm -rf "${pkg_root}"
    mkdir -p "${pkg_root}/payload/opt/openllm-rpc-worker"
    mkdir -p "${pkg_root}/scripts"

    cp "${SCRIPT_DIR}/install-rpc-worker.sh" "${pkg_root}/payload/opt/openllm-rpc-worker/"
    cp -r "${PROJECT_ROOT}/runtime-binaries" "${pkg_root}/payload/opt/openllm-rpc-worker/"

    cat > "${pkg_root}/scripts/postinstall" <<'EOF'
#!/bin/sh
set -e
/opt/openllm-rpc-worker/install-rpc-worker.sh macos-metal
EOF
    chmod 0755 "${pkg_root}/scripts/postinstall"

    cat > "${pkg_root}/PackageInfo.xml" <<EOF
<?xml version="1.0" encoding="utf-8"?>
<pkg-info format-version="2" identifier="studio.openllm.rpc-worker" version="${VERSION}" install-location="/" auth="root">
    <payload numberOfFiles="1" installKBytes="0"/>
    <bundle-version/>
</pkg-info>
EOF

    echo "[package-workers] Created ${pkg_root} (build .pkg on macOS with productbuild)"
}

# ---------------------------------------------------------------------------
# Windows .msi WiX source + placeholder MSI
# ---------------------------------------------------------------------------
build_msi() {
    local wxs="${DIST_DIR}/${PKG_NAME}.wxs"
    local msi="${DIST_DIR}/${PKG_NAME}.msi"

    cat > "${wxs}" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<Wix xmlns="http://schemas.microsoft.com/wix/2006/wi">
  <Product Id="*" Name="OpenLLM Studio RPC Worker" Language="1033" Version="${VERSION}" Manufacturer="OpenLLM Studio" UpgradeCode="f47ac10b-58cc-4372-a567-0e02b2c3d479">
    <Package InstallerVersion="200" Compressed="yes" InstallScope="perMachine" />
    <MajorUpgrade DowngradeErrorMessage="A newer version is already installed." />
    <MediaTemplate EmbedCab="yes" />
    <Feature Id="ProductFeature" Title="OpenLLM RPC Worker" Level="1">
      <ComponentGroupRef Id="ProductComponents" />
    </Feature>
    <Directory Id="TARGETDIR" Name="SourceDir">
      <Directory Id="ProgramFiles64Folder">
        <Directory Id="INSTALLFOLDER" Name="OpenLLM RPC Worker">
          <Component Id="InstallScript" Guid="*">
            <File Source="\$(var.ScriptDir)\\install-rpc-worker.ps1" />
          </Component>
        </Directory>
      </Directory>
    </Directory>
    <ComponentGroup Id="ProductComponents">
      <ComponentRef Id="InstallScript" />
    </ComponentGroup>
  </Product>
</Wix>
EOF

    # Placeholder MSI. Build the real installer on Windows with:
    #   candle -dScriptDir=.. OpenLLM-RPC-Worker.wxs
    #   light -ext WixUIExtension -cultures:en-us OpenLLM-RPC-Worker.wixobj -o OpenLLM-RPC-Worker.msi
    printf 'PK\x03\x04' > "${msi}"
    echo "[package-workers] Created ${wxs} and placeholder ${msi}"
}

build_deb
build_pkg
build_msi

echo "[package-workers] Done. Artifacts in ${DIST_DIR}:"
ls -1 "${DIST_DIR}" | sed 's/^/  /'
