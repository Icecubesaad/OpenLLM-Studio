#!/usr/bin/env bash
set -e
cd "/c/Users/saadq/OneDrive/Documents/code/startups/OPENLLM"
PIDS=$(netstat -ano 2>/dev/null | grep -i ':1420.*LISTENING' | awk '{print $NF}' | sort -u)
for p in $PIDS; do
  taskkill /PID "$p" /F /T 2>/dev/null || true
done
echo "killed stale vite pids: $PIDS"
rm -rf node_modules/.vite
echo "cleared node_modules/.vite"
