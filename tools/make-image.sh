#!/usr/bin/env bash
# 在没有 docker 权限的机器上，手工拼装 docker 镜像归档（docker load 可直接导入）
# 用法：bash tools/make-image.sh  →  产出 build-img/memopad-0.2.0-image.tar.gz
set -euo pipefail

SRC="$(cd "$(dirname "$0")/.." && pwd)"          # memopad 根目录
WORK=/tmp/imgbuild
BASE=$WORK/base                                  # 基础镜像（skopeo dir 格式）
ROOTFS=$WORK/rootfs                              # 拼装后的根文件系统
OUT="$SRC/build-img"
BASE_REF="docker.m.daocloud.io/library/node:22-bookworm-slim"

echo "==> 1/6 拉取基础镜像（无 docker 也能拉，用 skopeo）"
rm -rf "$BASE"; mkdir -p "$BASE"
skopeo copy --override-arch amd64 --override-os linux "docker://$BASE_REF" "dir:$BASE"

echo "==> 2/6 按顺序解包各层"
rm -rf "$ROOTFS"; mkdir -p "$ROOTFS"
python3 - "$BASE" <<'PY' > "$WORK/layers.txt"
import json, sys
m = json.load(open(sys.argv[1] + "/manifest.json"))
for l in m["layers"]:
    print(l["digest"].split(":")[1])
PY
while read -r h; do sudo tar -xzf "$BASE/$h" -C "$ROOTFS" --numeric-owner 2>/dev/null || true; done < "$WORK/layers.txt"

echo "==> 3/6 放入应用"
sudo mkdir -p "$ROOTFS/app/server" "$ROOTFS/app/web" "$ROOTFS/data"
sudo cp -a "$SRC/server/src" "$SRC/server/package.json" "$SRC/server/tsconfig.json" "$ROOTFS/app/server/"
sudo cp -a "$SRC/server/node_modules" "$ROOTFS/app/server/"
sudo cp -a "$SRC/web/dist" "$ROOTFS/app/web/"
sudo cp -a "$SRC/plugins" "$ROOTFS/app/"
# 镜像里跑应用不需要 npm / npx / corepack
sudo rm -rf "$ROOTFS/usr/local/lib/node_modules/npm" "$ROOTFS/usr/local/bin/npm" \
            "$ROOTFS/usr/local/bin/npx" "$ROOTFS/usr/local/bin/corepack" "$ROOTFS/root/.npm"
# slim 镜像不带 CA 证书，补上（插件出网要用）
sudo mkdir -p "$ROOTFS/etc/ssl/certs"
sudo cp /etc/ssl/certs/ca-certificates.crt "$ROOTFS/etc/ssl/certs/ca-certificates.crt"
# /dev 基础设备节点（docker 运行时会自己挂，这里补上便于本地 chroot 自检）
for d in "null c 1 3" "zero c 1 5" "random c 1 8" "urandom c 1 9" "tty c 5 0"; do
  set -- $d; sudo mknod "$ROOTFS/dev/$1" "$2" "$3" "$4" 2>/dev/null || true; sudo chmod 666 "$ROOTFS/dev/$1" 2>/dev/null || true
done

echo "==> 4/6 打层 + 算 diff_id"
mkdir -p "$OUT"
sudo tar -C "$ROOTFS" --numeric-owner -cf "$WORK/layer.tar" .
sudo chown "$(id -u):$(id -g)" "$WORK/layer.tar"
python3 - "$WORK" "$OUT" <<'PY'
import hashlib, json, os, sys, time
work, out = sys.argv[1], sys.argv[2]
h = hashlib.sha256()
with open(os.path.join(work, "layer.tar"), "rb") as f:
    for c in iter(lambda: f.read(1 << 20), b""):
        h.update(c)
diff_id = "sha256:" + h.hexdigest()
created = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
cfg = {
    "architecture": "amd64", "os": "linux", "created": created,
    "config": {
        "Env": [
            "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
            "MEMOPAD_DATA=/data",
            "MEMOPAD_WEB=/app/web/dist",
            "MEMOPAD_PLUGINS=/app/plugins",
            "NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt",
            "PORT=3000",
            "NODE_ENV=production",
            "TZ=Asia/Shanghai",
        ],
        "Cmd": ["/usr/local/bin/node", "/app/server/node_modules/.bin/tsx", "src/index.ts"],
        "WorkingDir": "/app/server",
        "ExposedPorts": {"3000/tcp": {}},
        "Volumes": {"/data": {}, "/app/plugins": {}},
        "Labels": {
            "org.opencontainers.image.title": "MemoPad",
            "org.opencontainers.image.description": "像手机便签一样轻的自托管笔记",
            "org.opencontainers.image.version": "0.2.0",
            "org.opencontainers.image.licenses": "MIT",
        },
    },
    "rootfs": {"type": "layers", "diff_ids": [diff_id]},
    "history": [{"created": created, "created_by": "ADD rootfs / # node:22-bookworm-slim + MemoPad 0.2.0"}],
}
json.dump(cfg, open(os.path.join(out, "config.json"), "w"))
json.dump([{"Config": "config.json", "RepoTags": ["memopad:0.2.0"], "Layers": ["layer.tar"]}],
          open(os.path.join(out, "manifest.json"), "w"))
json.dump({"memopad": {"0.2.0": h.hexdigest()}}, open(os.path.join(out, "repositories"), "w"))
print("diff_id =", diff_id)
PY

echo "==> 5/6 组装 docker-archive"
cp "$WORK/layer.tar" "$OUT/layer.tar"
( cd "$OUT" && tar -cf memopad-0.2.0-image.tar manifest.json repositories config.json layer.tar )
rm -f "$OUT/layer.tar"

echo "==> 6/6 gzip"
gzip -6 -f "$OUT/memopad-0.2.0-image.tar"
ls -lh "$OUT/memopad-0.2.0-image.tar.gz"
