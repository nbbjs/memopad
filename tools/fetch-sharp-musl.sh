#!/usr/bin/env bash
# 下载 musl 版 sharp（v2.0）
# ------------------------------------------------------------------
# 为什么需要这一步：镜像底座是 alpine（musl libc），开发机/CI 是 glibc。
# sharp 是原生模块，libvips.so 和 .node 都与 libc 绑定，glibc 版在 alpine 里
# 一 require 就报 "Error loading shared library ld-linux-x86-64.so.2"。
# npm 的 --libc=musl 参数能装出正确的平台包（npm >= 10），装到 build-img/sharpmusl 备用，
# 打镜像时由 make-image-slim.sh 复制进容器。**不要**覆盖 server/node_modules（本地调试要用 glibc 版）。
set -euo pipefail

SRC="$(cd "$(dirname "$0")/.." && pwd)"
DST="$SRC/build-img/sharpmusl"
VER="$(node -p "require('$SRC/server/node_modules/sharp/package.json').version" 2>/dev/null || echo 0.35.6)"

if [ -d "$DST/node_modules/@img/sharp-libvips-linuxmusl-x64" ]; then
  echo "已是 musl 版 sharp ${VER}：$DST"
  exit 0
fi

echo "==> 安装 sharp ${VER} (linuxmusl-x64) 到 $DST"
rm -rf "$DST"; mkdir -p "$DST"
cd "$DST"
cat > package.json <<'JSON'
{ "name": "memopad-sharp-musl", "private": true, "version": "1.0.0" }
JSON
npm i "sharp@${VER}" --os=linux --cpu=x64 --libc=musl --no-audit --no-fund
du -sh node_modules/@img/* 2>/dev/null || true
echo "完成：$DST/node_modules"
