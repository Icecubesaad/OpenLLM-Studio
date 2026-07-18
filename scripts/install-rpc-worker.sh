#!/usr/bin/env bash
#
# Install an OpenLLM Studio RPC worker on Linux or macOS.
#
# Usage:
#   ./install-rpc-worker.sh <os-backend>
#
#   os-backend is one of:
#     linux-cuda, linux-vulkan, linux-rocm, linux-sycl, linux-openvino,
#     macos-metal, macos-vulkan
#
# The script downloads the matching official llama.cpp b10066 archive, extracts
# rpc-server (and llama-server / llama-cli), and installs rpc-server as a
# systemd service on Linux or a launchd LaunchAgent on macOS.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
RUNTIME_DIR="${PROJECT_ROOT}/runtime-binaries"
VERSION="b10066"
RPC_PORT="${RPC_PORT:-50052}"
# Generate a 256-bit auth token for this worker. Pass RPC_AUTH_TOKEN to reuse
# an existing token across reinstalls. The token is LAN-bound: the service
# listens on all interfaces, but the cluster layer requires this token.
RPC_AUTH_TOKEN="${RPC_AUTH_TOKEN:-$(head -c 32 /dev/urandom | xxd -p -c 64)}"
# Optional PEM-encoded TLS credentials. When all three are provided, they are
# written to disk and passed to rpc-server via --rpc-cert and --rpc-key.
TLS_DIR="${TLS_DIR:-/opt/openllm-rpc-worker/tls}"
RPC_CA_CERT="${RPC_CA_CERT:-}"
RPC_WORKER_CERT="${RPC_WORKER_CERT:-}"
RPC_WORKER_KEY="${RPC_WORKER_KEY:-}"


usage() {
    echo "Usage: $0 <os-backend> [--check]"
    echo ""
    echo "Available backends:"
    echo "  linux-cuda, linux-vulkan, linux-rocm, linux-sycl, linux-openvino"
    echo "  macos-metal, macos-vulkan"
    echo ""
    echo "Options:"
    echo "  --check  Verify the rpc-server binary exists for this backend and exit."
    echo "           Returns 0 if present, 1 if missing."
    echo ""
    echo "Environment variables:"
    echo "  RPC_PORT       port for rpc-server to listen on (default: 50052)"
    echo "  RPC_AUTH_TOKEN shared secret required by the head node (default: auto-generated)"
    echo "  VERSION        llama.cpp release version (default: b10066)"
    exit 0
}

if [[ "$#" -eq 0 || "$1" == "--help" || "$1" == "-h" ]]; then
    usage
fi

BACKEND="$1"
CHECK_MODE="${2:-}"
if [[ "$BACKEND" == "--check" ]]; then
    echo "Error: --check must follow the backend name" >&2
    exit 1
fi

manifest_file="${RUNTIME_DIR}/${BACKEND}/manifest.json"
if [[ ! -f "$manifest_file" ]]; then
    echo "Error: manifest not found at ${manifest_file}" >&2
    echo "Run with --help for available backends." >&2
    exit 1
fi

ext_dir="${RUNTIME_DIR}/${BACKEND}/${VERSION}"
rpc_server="${ext_dir}/rpc-server"

if [[ "$CHECK_MODE" == "--check" ]]; then
    if [[ -x "$rpc_server" ]]; then
        echo "OK: ${rpc_server}"
        exit 0
    else
        echo "Missing: ${rpc_server}" >&2
        echo "Run '$0 ${BACKEND}' to download and install." >&2
        exit 1
    fi
fi

# Minimal JSON parsing with grep/sed; sufficient for the simple manifest format.
DOWNLOAD_URL="$(grep -o '"download_url": *"[^"]*"' "$manifest_file" | sed 's/.*: *"\(.*\)"/\1/')"
if [[ -z "$DOWNLOAD_URL" ]]; then
    echo "Error: download_url missing from manifest" >&2
    exit 1
fi

archive_name="$(basename "$DOWNLOAD_URL")"
ext_dir="${RUNTIME_DIR}/${BACKEND}/${VERSION}"
mkdir -p "$ext_dir"

archive_path="${ext_dir}/${archive_name}"
if [[ ! -f "$archive_path" ]]; then
    echo "Downloading ${archive_name} ..."
    curl -fsSL -o "$archive_path" "$DOWNLOAD_URL"
fi

if [[ "$CHECK_MODE" == "--check" ]]; then
    # Already handled above; this guards against accidental re-ordering.
    exit 0
fi

echo "Extracting ${archive_name} ..."
case "$archive_name" in
    *.tar.gz)
        tar -xzf "$archive_path" -C "$ext_dir" --strip-components=1
        ;;
    *.zip)
        unzip -q -o "$archive_path" -d "$ext_dir"
        ;;
    *)
        echo "Error: unknown archive format ${archive_name}" >&2
        exit 1
        ;;
esac

rpc_server="${ext_dir}/rpc-server"
if [[ ! -f "$rpc_server" ]]; then
    echo "Error: rpc-server binary not found after extraction" >&2
    exit 1
fi
chmod +x "$rpc_server"

install_linux_service() {
    local unit="openllm-rpc-worker.service"
    local user_unit_dir="${HOME}/.config/systemd/user"
    mkdir -p "$user_unit_dir"

    local tls_args=""
    if [[ -n "$RPC_WORKER_CERT" && -n "$RPC_WORKER_KEY" ]]; then
        mkdir -p "$TLS_DIR"
        printf '%s' "$RPC_CA_CERT" > "${TLS_DIR}/ca.crt"
        printf '%s' "$RPC_WORKER_CERT" > "${TLS_DIR}/worker.crt"
        printf '%s' "$RPC_WORKER_KEY" > "${TLS_DIR}/worker.key"
        chmod 600 "${TLS_DIR}/worker.key"
        tls_args=" --rpc-cert ${TLS_DIR}/worker.crt --rpc-key ${TLS_DIR}/worker.key"
    fi

    cat > "${user_unit_dir}/${unit}" <<EOF
[Unit]
Description=OpenLLM Studio RPC worker
After=network.target

[Service]
Type=simple
Environment="OPENLLM_RPC_TOKEN=${RPC_AUTH_TOKEN}"
ExecStart=${rpc_server} --host 0.0.0.0 --port ${RPC_PORT}${tls_args}
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
EOF

    systemctl --user daemon-reload
    systemctl --user enable "$unit"
    systemctl --user restart "$unit" || true
    echo "Installed and started user systemd service: ${unit}"
}

install_macos_launchagent() {
    local plist="com.openllm.rpc-worker.plist"
    local launch_dir="${HOME}/Library/LaunchAgents"
    mkdir -p "$launch_dir"

    cat > "${launch_dir}/${plist}" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.openllm.rpc-worker</string>
    <key>EnvironmentVariables</key>
    <dict>
        <key>OPENLLM_RPC_TOKEN</key>
        <string>${RPC_AUTH_TOKEN}</string>
    </dict>
    <key>ProgramArguments</key>
    <array>
        <string>${rpc_server}</string>
        <string>--host</string>
        <string>0.0.0.0</string>
        <string>--port</string>
        <string>${RPC_PORT}</string>
$(if [[ -n "$RPC_WORKER_CERT" && -n "$RPC_WORKER_KEY" ]]; then
    mkdir -p "$TLS_DIR"
    printf '%s' "$RPC_CA_CERT" > "${TLS_DIR}/ca.crt"
    printf '%s' "$RPC_WORKER_CERT" > "${TLS_DIR}/worker.crt"
    printf '%s' "$RPC_WORKER_KEY" > "${TLS_DIR}/worker.key"
    chmod 600 "${TLS_DIR}/worker.key"
    cat <<TSL
        <string>--rpc-cert</string>
        <string>${TLS_DIR}/worker.crt</string>
        <string>--rpc-key</string>
        <string>${TLS_DIR}/worker.key</string>
TSL
fi)
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>StandardOutPath</key>
    <string>${HOME}/Library/Logs/openllm-rpc-worker.log</string>
    <key>StandardErrorPath</key>
    <string>${HOME}/Library/Logs/openllm-rpc-worker.error.log</string>
</dict>
</plist>
EOF

    launchctl unload "${launch_dir}/${plist}" 2>/dev/null || true
    launchctl load "${launch_dir}/${plist}"
    echo "Installed and started LaunchAgent: ${plist}"
}

OS_NAME="$(uname -s | tr '[:upper:]' '[:lower:]')"
case "$OS_NAME" in
    linux)
        install_linux_service
        ;;
    darwin)
        install_macos_launchagent
        ;;
    *)
        echo "Error: unsupported OS ${OS_NAME}" >&2
        exit 1
        ;;
esac

echo "RPC worker installed successfully on port ${RPC_PORT}."
echo "Auth token: ${RPC_AUTH_TOKEN}"
echo "IMPORTANT: this worker listens on 0.0.0.0. Only deploy on a trusted LAN or bind to a specific interface."
