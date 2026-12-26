#!/usr/bin/env bash
# 下载 better-sqlite3 官方预编译二进制并提取 .node（维护用，交付时不需执行）
set -u
cd "$(dirname "$0")"

BS3VER="12.11.1"
BASE="https://github.com/WiseLibs/better-sqlite3/releases/download/v${BS3VER}"

for abi in 127 137; do
  name="better-sqlite3-v${BS3VER}-node-v${abi}-win32-x64.tar.gz"
  out="bs3-v${BS3VER}-node-v${abi}-win32-x64.tar.gz"
  echo "--- node-v${abi} ---"
  for attempt in 1 2 3 4 5; do
    curl -sL --retry 3 --retry-delay 2 --max-time 180 -o "$out" "${BASE}/${name}"
    sz=$(stat -c%s "$out" 2>/dev/null || echo 0)
    echo "  attempt ${attempt}: ${sz} bytes"
    if [ "$sz" -gt 500000 ]; then
      break
    fi
  done
  rm -rf "x${abi}"
  mkdir -p "x${abi}"
  tar -xzf "$out" -C "x${abi}"
  src=$(find "x${abi}" -name "better_sqlite3.node" | head -1)
  echo "  提取: ${src}"
  cp "$src" "better_sqlite3-node-v${abi}.node"
  rm -rf "x${abi}"
done

rm -f *.tar.gz
echo "--- 结果 ---"
ls -la *.node
