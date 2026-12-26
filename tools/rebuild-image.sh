#!/usr/bin/env bash
# 用已存在的 docker-archive 打新版本镜像（不需要 docker / skopeo / 网络）
# 原理：把旧镜像解包 → 替换 /app 下的应用与插件 → 重打单层 → 改 config 版本号 → 重新gzip
# 用法：bash tools/rebuild-image.sh 0.1.0 0.2.0
set -euo pipefail

SRC="$(cd "$(dirname "$0")/.." && pwd)"
OLD_VER="${1:-0.1.0}"
NEW_VER="${2:-0.2.0}"
OLD_TGZ="$SRC/build-img/memopad-${OLD_VER}-image.tar.gz"
WORK=/tmp/rebuild
OUT="$SRC/build-img"
[ -f "$OLD_TGZ" ] || { echo "找不到基础镜像 $OLD_TGZ"; exit 1; }

echo "==> 1/5 解包旧镜像"
sudo rm -rf "$WORK"; mkdir -p "$WORK/img" "$WORK/rootfs"
tar -xzf "$OLD_TGZ" -C "$WORK/img"
# 层文件名可能是 layer.tar，也可能是 sha256 摘要（取决于当初怎么打的）
LAYER_OLD="$(python3 -c "import json,sys;print(json.load(open(sys.argv[1]))[0]['Layers'][0])" "$WORK/img/manifest.json")"
sudo tar -xf "$WORK/img/$LAYER_OLD" -C "$WORK/rootfs"

echo "==> 2/5 替换应用（server/src、web/dist、plugins）"
sudo rm -rf "$WORK/rootfs/app/server/src" "$WORK/rootfs/app/web/dist" "$WORK/rootfs/app/plugins"
sudo mkdir -p "$WORK/rootfs/app/server" "$WORK/rootfs/app/web"
sudo cp -a "$SRC/server/src" "$WORK/rootfs/app/server/"
sudo cp -a "$SRC/server/package.json" "$SRC/server/tsconfig.json" "$WORK/rootfs/app/server/"
sudo cp -a "$SRC/server/node_modules" "$WORK/rootfs/app/server/"
sudo cp -a "$SRC/web/dist" "$WORK/rootfs/app/web/"
sudo cp -a "$SRC/plugins" "$WORK/rootfs/app/"
sudo mkdir -p "$WORK/rootfs/data/plugins"

echo "==> 3/5 重打单层"
( cd "$WORK/rootfs" && sudo tar -cf "$WORK/layer.tar" --numeric-owner . )
sudo chmod 644 "$WORK/layer.tar"

echo "==> 4/5 改版本号 + 组装 manifest"
python3 - "$WORK" "$NEW_VER" <<'PY'
import json, os, sys, hashlib, time
work, ver = sys.argv[1], sys.argv[2]
img = os.path.join(work, "img")

cfg = json.load(open(os.path.join(img, "config.json")))
labels = cfg.setdefault("config", {}).setdefault("Labels", {})
# 内置插件 + 用户插件双目录：用户插件放 /data/plugins，重启即加载
env = cfg.setdefault("config", {}).setdefault("Env", [])
env[:] = [e for e in env if not e.startswith("MEMOPAD_PLUGINS=")]
env.append("MEMOPAD_PLUGINS=/app/plugins:/data/plugins")
labels["org.opencontainers.image.version"] = ver
labels["org.opencontainers.image.title"] = "MemoPad"
cfg["history"] = [{
    "created": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    "created_by": f"MemoPad {ver} on node:22-bookworm-slim",
}]
json.dump(cfg, open(os.path.join(work, "config.json"), "w"), indent=1)

# 层内容变了，摘要必须重算
h = hashlib.sha256()
with open(os.path.join(work, "layer.tar"), "rb") as f:
    for chunk in iter(lambda: f.read(1 << 20), b""):
        h.update(chunk)
digest = h.hexdigest()
os.replace(os.path.join(work, "layer.tar"), os.path.join(work, digest))

json.dump([{"Config": "config.json", "RepoTags": [f"memopad:{ver}"], "Layers": [digest]}],
          open(os.path.join(work, "manifest.json"), "w"), indent=1)
json.dump({"memopad": {ver: digest}}, open(os.path.join(work, "repositories"), "w"), indent=1)
PY

echo "==> 5/5 打包"
cd "$WORK"
LAYER="$(ls | grep -E '^[0-9a-f]{64}$')"
tar -cf "memopad-${NEW_VER}-image.tar" manifest.json repositories config.json "$LAYER"
gzip -6 -f "memopad-${NEW_VER}-image.tar"
mkdir -p "$OUT"
mv "memopad-${NEW_VER}-image.tar.gz" "$OUT/"
ls -lh "$OUT/memopad-${NEW_VER}-image.tar.gz"
