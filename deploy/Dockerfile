# syntax=docker/dockerfile:1
# Build context: the repository root.
#   docker build -f deploy/Dockerfile -t openllm-studio:local .
#
# Runs the headless team host + built console inside the customer's VPC.
# The final image contains no GUI, no desktop session and no embedded secrets.

# ---------------------------------------------------------------------------
# 1. Console (React/Vite) — static assets only
# ---------------------------------------------------------------------------
FROM node:20-bookworm-slim AS console
WORKDIR /workspace
COPY package.json package-lock.json tsconfig.json tsconfig.node.json vite.config.ts index.html ./
COPY src ./src
COPY public ./public
RUN npm ci --no-audit --no-fund && npm run build

# ---------------------------------------------------------------------------
# 2. Headless host — reuse the exact Rust library shipped in the desktop app
# ---------------------------------------------------------------------------
FROM rust:1.89-bookworm AS builder
RUN apt-get update && apt-get install -y --no-install-recommends \
        build-essential pkg-config libssl-dev curl \
        libwebkit2gtk-4.1-dev libjavascriptcoregtk-4.1-dev \
        libsoup-3.0-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /workspace
COPY src-tauri ./src-tauri
COPY deploy/headless ./deploy/headless
RUN cargo build --release --manifest-path deploy/headless/Cargo.toml

# ---------------------------------------------------------------------------
# 3. Runtime — non-root, read-only filesystem except the mounted /data volume
# ---------------------------------------------------------------------------
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates wget \
        libwebkit2gtk-4.1-37 libjavascriptcoregtk-4.1-18 \
        libsoup-3.0-0 libgtk-3-0 libayatana-appindicator3-1 librsvg2-2 \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --uid 10001 --shell /usr/sbin/nologin openllm \
    && mkdir -p /data /app/console \
    && chown -R openllm:openllm /data /app

COPY --from=builder /workspace/target/release/openllm-headless /usr/local/bin/openllm-headless
COPY --from=console /workspace/dist /app/console

USER openllm
ENV OPENLLM_DB_PATH=/data/openllm.db \
    OPENLLM_CONSOLE_DIR=/app/console \
    OPENLLM_BIND_ADDR=0.0.0.0:8080 \
    RUST_LOG=info
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD ["wget", "-qO-", "http://127.0.0.1:8080/healthz"]
ENTRYPOINT ["/usr/local/bin/openllm-headless"]
