#!/usr/bin/env bash
# 极简镜像构建（v0.4 起使用）
#
# 为什么不用 tools/rebuild-image.sh：
#   旧脚本是在 node:22-bookworm-slim 上"套壳"，底座本身就 76MB，
#   加上 56MB 的 node_modules，成品 86MB，飞牛的收集口子传不上去。
#
# 现在改为：
#   1) 底座换成 node:22-alpine（约 60MB 压缩后）；
#   2) 服务端用 esbuild 打成单文件 index.cjs（143KB），不再带 typescript/tsx/@esbuild（省 35MB）；
#   3) 原生模块 better-sqlite3 换成自己编的 musl 版本，只保留 lib + .node；
#   4) 删掉 npm / yarn / corepack / 头文件 / man；
#   5) 底座各层 + 应用合成**单层**，gzip -9，成品约 45MB。
#
# 用法：bash tools/make-image-slim.sh 0.4.0
set -euo pipefail

SRC="$(cd "$(dirname "$0")/.." && pwd)"
VER="${1:?用法: make-image-slim.sh <版本号>}"
WORK=/tmp/slimbuild
BASE=/tmp/base_alpine
OUT="$SRC/build-img"

echo "==> 0/7 准备底座（node:22-alpine）"
if [ ! -f "$BASE/manifest.json" ]; then
  # 国内直连 Docker Hub 常年不稳，按顺序试国内镜像站，官方放最后兜底。
  # 注意 pull-image.py 里带了 docker 的 User-Agent —— 有些站会 403 掉 python-urllib。
  ok=""
  for R in docker.1ms.run docker.m.daocloud.io hub.rat.dev docker.xuanyuan.me registry-1.docker.io; do
    echo "   尝试源: $R"
    if REGISTRY="$R" REPO=library/node TAG=22-alpine ARCH=amd64 \
         timeout 600 python3 "$SRC/tools/pull-image.py" "$BASE" 2>&1 | grep -q '✓ 完成'; then
      echo "   底座拉取成功（$R）"; ok=1; break
    fi
    rm -rf "$BASE"; mkdir -p "$BASE"
  done
  [ -n "$ok" ] || { echo "❌ 所有镜像源都失败了，检查网络或改 REGISTRY"; exit 1; }
fi

echo "==> 1/7 解包底座到 rootfs"
sudo rm -rf "$WORK"; mkdir -p "$WORK/rootfs"
for d in $(python3 -c "import json;print(' '.join(l['digest'].split(':')[1] for l in json.load(open('$BASE/manifest.json'))['layers']))"); do
  sudo tar -xzf "$BASE/$d" -C "$WORK/rootfs" 2>/dev/null || true
done

echo "==> 2/7 剪掉运行时用不到的东西"
sudo rm -rf "$WORK/rootfs/usr/local/lib/node_modules/npm" \
            "$WORK/rootfs/usr/local/lib/node_modules/corepack" \
            "$WORK/rootfs/opt/yarn-v"* \
            "$WORK/rootfs/usr/local/include" \
            "$WORK/rootfs/usr/local/share" \
            "$WORK/rootfs/usr/share/man" "$WORK/rootfs/usr/share/doc" \
            "$WORK/rootfs/var/cache/apk" \
            "$WORK/rootfs/root/.cache" "$WORK/rootfs/tmp/"*
for link in npm npx yarn yarnpkg corepack; do
  sudo rm -f "$WORK/rootfs/usr/local/bin/$link"
done
# node 自带调试符号，strip 一下能省 15MB（压缩后约 4MB）
sudo strip "$WORK/rootfs/usr/local/bin/node" || echo "   (strip 失败，忽略)"

echo "==> 3/7 编译服务端单文件包"
( cd "$SRC/server" && ./node_modules/.bin/esbuild src/index.ts \
    --bundle --platform=node --target=node20 --format=cjs \
    --outfile=dist-bundle/index.cjs --external:better-sqlite3 --external:sharp --log-level=warning )

echo "==> 4/7 放置应用"
R="$WORK/rootfs"
sudo mkdir -p "$R/app/server/node_modules" "$R/app/web" "$R/data/plugins"
sudo cp -a "$SRC/server/dist-bundle/index.cjs" "$R/app/server/index.cjs"

# better-sqlite3 只留运行必需：package.json + lib + musl 版 .node
BS3="$R/app/server/node_modules/better-sqlite3"
sudo mkdir -p "$BS3/build/Release"
sudo cp -a "$SRC/server/node_modules/better-sqlite3/package.json" "$BS3/"
sudo cp -a "$SRC/server/node_modules/better-sqlite3/lib" "$BS3/"
sudo cp -a "$SRC/build-img/musl/better_sqlite3.node" "$BS3/build/Release/"
sudo cp -a "$SRC/server/node_modules/bindings" "$SRC/server/node_modules/file-uri-to-path" \
           "$R/app/server/node_modules/"

# sharp（v2.0 缩略图）：必须用 musl 版原生包
# ------------------------------------------------------------------
# 宿主是 alpine（musl libc），开发机是 glibc，两者的 .node 与 libvips.so 不能混用。
# 所以镜像里铺的是 /tmp/sharpmusl 里那份 musl 构建（见 tools/fetch-sharp-musl.sh），
# 不是 server/node_modules 里的 glibc 版。少铺一个平台包，启动时 require('sharp') 直接崩。
SHARP_SRC="$SRC/build-img/sharpmusl/node_modules"
if [ ! -d "$SHARP_SRC/@img/sharp-libvips-linuxmusl-x64" ]; then
  echo "❌ 缺 musl 版 sharp，先跑 bash tools/fetch-sharp-musl.sh"; exit 1
fi
sudo mkdir -p "$R/app/server/node_modules/@img"
sudo cp -a "$SRC/server/node_modules/sharp" "$R/app/server/node_modules/"

# ★ v2.0.1 修正（真机炸过一次）：
#   以前这里手写点名，只拷 sharp-linuxmusl-x64 + sharp-libvips-linuxmusl-x64，
#   漏了 @img/colour —— sharp 0.34 起把颜色空间拆成独立包，colour.cjs 第 5 行就 require 它。
#   结果容器启动 0.7 秒 MODULE_NOT_FOUND（Cannot find module '@img/colour'）→
#   restart: unless-stopped 无限重启，RestartCount 一路涨。
#   现在改成"按 sharp 自己的 package.json dependencies 推导"：它声明什么就铺什么，
#   sharp 以后再拆包也不会漏；下面还有一道硬校验兜底。
# 注意：sharp 的依赖分两处声明 —— dependencies（真有 require 的：@img/colour、detect-libc、semver）
# 和 optionalDependencies（平台原生包）。**只读 dependencies 会漏掉 libvips 与 .node**，
# 我第一次改就只读了一半，结果镜像里只剩 colour、47MB（少 8MB libvips）——两个来源都要看。
SHARP_DEPS=$(node -e "const p=require('$SHARP_SRC/sharp/package.json');console.log(Object.keys(p.dependencies||{}).join(' '))")
SHARP_OPT=$(node -e "const p=require('$SHARP_SRC/sharp/package.json');console.log(Object.keys(p.optionalDependencies||{}).filter(k=>k.includes('linuxmusl-x64')).join(' '))")
echo "   sharp 依赖: $SHARP_DEPS"
echo "   sharp 平台包: $SHARP_OPT"
for d in $SHARP_DEPS $SHARP_OPT; do
  case "$d" in
    @img/*)
      # 平台包：只用 musl-x64 那几个（glibc 版等别的架构都不要）
      if [ -d "$SHARP_SRC/@img/$d" ]; then sudo cp -a "$SHARP_SRC/@img/$d" "$R/app/server/node_modules/@img/";
      elif [ -d "$SHARP_SRC/$d" ]; then sudo cp -a "$SHARP_SRC/$d" "$R/app/server/node_modules/@img/"; fi
      ;;
    *)
      # 纯 JS 依赖从宿主 node_modules 取
      if [ -d "$SRC/server/node_modules/$d" ]; then sudo cp -a "$SRC/server/node_modules/$d" "$R/app/server/node_modules/";
      elif [ -d "$SHARP_SRC/$d" ]; then sudo cp -a "$SHARP_SRC/$d" "$R/app/server/node_modules/"; fi
      ;;
  esac
done
# wasm32 是给浏览器/无原生环境兜底的，容器里用不到，删掉省 8MB
sudo rm -rf "$R/app/server/node_modules/@img/sharp-wasm32"

# 硬校验：sharp 声明的每个依赖都必须真的躺在镜像里，缺一个就当场停，不许出厂
MISSING=""
for d in $SHARP_DEPS $SHARP_OPT; do
  [ -e "$R/app/server/node_modules/$d" ] || MISSING="$MISSING $d"
done
# 三处最要命的文件逐个点名（目录在但文件缺，等于没有）。
# 注意文件名带版本号：sharp-linuxmusl-x64-0.35.6.node / libvips-cpp.so.8.18.8，所以用通配，
# 别写死——sharp 一升版本，写死的路径就永远对不上。
NM="$R/app/server/node_modules"
[ -f "$NM/@img/colour/package.json" ] || MISSING="$MISSING @img/colour/package.json"
ls "$NM/@img/sharp-linuxmusl-x64/lib/"*.node >/dev/null 2>&1 || MISSING="$MISSING @img/sharp-linuxmusl-x64/lib/*.node"
ls "$NM/@img/sharp-libvips-linuxmusl-x64/lib/"libvips-cpp.so* >/dev/null 2>&1 || MISSING="$MISSING @img/sharp-libvips-linuxmusl-x64/lib/libvips-cpp.so*"
if [ -n "$MISSING" ]; then
  echo "❌ 镜像里缺 sharp 依赖:$MISSING"
  echo "   查 build-img/sharpmusl/node_modules（先跑 bash tools/fetch-sharp-musl.sh）或 server/node_modules"
  exit 1
fi
echo "   sharp 依赖齐全 ✓"

# 第二类炸点：libvips 是动态库，它 NEEDED 的基础库底座里必须真有。
# 缺 libstdc++.so.6 这类错误比 colour 更隐蔽——require 能过，第一次真正处理图片才炸。
VIPS_SO=$(ls "$R"/app/server/node_modules/@img/sharp-libvips-linuxmusl-x64/lib/libvips-cpp.so* 2>/dev/null | head -1)
if [ -n "$VIPS_SO" ] && command -v readelf >/dev/null 2>&1; then
  for so in $(readelf -d "$VIPS_SO" | sed -n 's/.*NEEDED.*\[\(.*\)\]/\1/p'); do
    case "$so" in
      libc.musl-*)
        [ -e "$R/lib/ld-musl-x86_64.so.1" ] || { echo "❌ 底座缺 musl loader $so"; exit 1; } ;;
      *)
        if ! ls "$R"/usr/lib/"$so"* >/dev/null 2>&1 && ! ls "$R"/lib/"$so"* >/dev/null 2>&1; then
          echo "❌ 底座缺 $so（libvips 需要它），处理第一张图时就会崩"; exit 1
        fi ;;
    esac
  done
  echo "   libvips 动态依赖齐全 ✓"
fi

sudo cp -a "$SRC/web/dist/." "$R/app/web/"
# 附带插件放 /app/plugin-store（v2.1.4 起，取代旧的 /app/builtin-plugins）
# ------------------------------------------------------------------
# 历史欠账：v1.6 为了躲开"空卷把内置插件盖掉"的坑，把插件挪到
# /app/builtin-plugins，并让它在 MEMOPAD_PLUGINS 里排第一 —— 于是用户
# 装的同 id 新版会被内置那份顶掉，版本号不动还不报错。
#
# 现在回到干净的做法：镜像里**没有已安装的插件**，这里只是"插件源"，
# 不参与 scanPlugins 扫描。首次启动由 server/src/plugins/store.ts 把它们
# 复制进用户插件目录（/app/plugins），装完就是普通插件：能关、能卸、能升级。
sudo cp -a "$SRC/plugins" "$R/app/plugin-store"
# 内置主题包（v1.1 起）：不铺进来的话容器里只剩用户目录，三套内置主题全丢
sudo cp -a "$SRC/server/themes" "$R/app/themes"
# 协议随镜像一起走：自托管的人翻 /app 就能看到自己拿到的是什么许可
if [ -f "$SRC/LICENSE" ]; then sudo cp -a "$SRC/LICENSE" "$R/app/LICENSE"; fi

echo "==> 5/7 组装 config / manifest"
python3 - "$WORK" "$VER" <<'PY'
import json, os, sys, time
work, ver = sys.argv[1], sys.argv[2]

cfg = {
    "architecture": "amd64",
    "os": "linux",
    "config": {
        "Env": [
            "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
            "MEMOPAD_DATA=/data",
            "MEMOPAD_WEB=/app/web",
            # v2.1.4 起镜像里不再有已安装的插件，只剩这两个可写目录：
            #   /app/plugins  —— 挂进卷的用户插件目录（主力）
            #   /data/plugins —— 通用 docker 部署的退路
            "MEMOPAD_PLUGINS=/app/plugins:/data/plugins",
            # 安装包附带的那批插件（不参与扫描，首次启动复制到上面第一个目录）
            "MEMOPAD_PLUGIN_STORE=/app/plugin-store",
            "MEMOPAD_THEMES=/app/themes",
            "PORT=3000",
            "NODE_ENV=production",
        ],
        "Entrypoint": ["node", "/app/server/index.cjs"],
        "ExposedPorts": {"3000/tcp": {}},
        "WorkingDir": "/data",
        "Volumes": {"/data": {}},
        "Labels": {
            "org.opencontainers.image.title": "MemoPad",
            "org.opencontainers.image.version": ver,
            "org.opencontainers.image.description": "轻量自托管便签 · 插件化 · 单层 alpine 镜像",
            "org.opencontainers.image.licenses": "MIT",
        },
    },
    "history": [{
        "created": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "created_by": f"MemoPad {ver} squashed on node:22-alpine",
    }],
    "rootfs": {"type": "layers", "diff_ids": []},
}
json.dump(cfg, open(os.path.join(work, "config.json"), "w"), indent=1)
PY

echo "==> 6/7 打单层"
( cd "$R" && sudo tar -cf "$WORK/layer.tar" --numeric-owner . )
sudo chmod 644 "$WORK/layer.tar"
python3 - "$WORK" "$VER" <<'PY'
import json, os, sys, hashlib
work, ver = sys.argv[1], sys.argv[2]
layer = os.path.join(work, "layer.tar")

# diff_id = 未压缩层摘要；layer 摘要按本项目惯例也用同一份（单层，无父层）
h = hashlib.sha256()
with open(layer, "rb") as f:
    for chunk in iter(lambda: f.read(1 << 20), b""):
        h.update(chunk)
digest = h.hexdigest()

cfg = json.load(open(os.path.join(work, "config.json")))
cfg["rootfs"]["diff_ids"] = [f"sha256:{digest}"]
json.dump(cfg, open(os.path.join(work, "config.json"), "w"), indent=1)

os.replace(layer, os.path.join(work, digest))
json.dump([{"Config": "config.json", "RepoTags": [f"memopad:{ver}"], "Layers": [digest]}],
          open(os.path.join(work, "manifest.json"), "w"), indent=1)
json.dump({"memopad": {ver: digest}}, open(os.path.join(work, "repositories"), "w"), indent=1)
print("   layer", digest[:16], round(os.path.getsize(os.path.join(work, digest))/1048576, 1), "MB")
PY

echo "==> 7/7 打包 gzip -9"
cd "$WORK"
LAYER="$(ls | grep -E '^[0-9a-f]{64}$')"
tar -cf "memopad-${VER}-image.tar" manifest.json repositories config.json "$LAYER"
gzip -9 -f "memopad-${VER}-image.tar"
mkdir -p "$OUT"
mv "memopad-${VER}-image.tar.gz" "$OUT/"
ls -lh "$OUT/memopad-${VER}-image.tar.gz"

# 自检（v2.0.1）：真在容器里 require 一次 sharp。
# 静态查文件只能证明"文件在"，证明不了 .node 能和容器里的 libc 配上、依赖树能不能解析；
# 2.0.0 就是静态看着齐、真机一跑 MODULE_NOT_FOUND 反复重启。
if sudo docker info >/dev/null 2>&1; then
  echo "==> 自检：把镜像 load 进本地 docker 并 require('sharp')"
  sudo docker load -i "$OUT/memopad-${VER}-image.tar.gz" >/dev/null 2>&1 || true
  # 注意：不能写 `docker run ... | tail -3` 再判断——管道的退出码是 tail 的，永远 0
  SHARP_OUT=$(sudo docker run --rm --entrypoint node "memopad:${VER}" \
       -e "const s=require('/app/server/node_modules/sharp');console.log('sharp ok',s.versions.sharp,'vips',s.versions.vips)" 2>&1) && SHARP_OK=1 || SHARP_OK=0
  echo "$SHARP_OUT" | tail -3
  if [ "$SHARP_OK" = "1" ]; then
    echo "   sharp 在容器内加载成功 ✓"
  else
    echo "❌ sharp 在容器内加载失败，这个镜像装上去会无限重启，不许出厂"
    exit 1
  fi
else
  echo "⚠️  本机 docker 不可用，跳过容器内自检（装机前务必手动验一次）"
fi

echo "完成：$OUT/memopad-${VER}-image.tar.gz"
