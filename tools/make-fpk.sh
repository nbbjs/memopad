#!/bin/bash
# 打包 FPK（飞牛应用中心安装包）——v0.10 起自带镜像，装完即用，不需要命令行 load
# ------------------------------------------------------------------
# 用法：bash tools/make-fpk.sh 0.10.0
#
# FPK 本质是一个 tar.gz（改后缀），里面固定这几样：
#   manifest          应用清单（appname/version/platform/端口…）
#   app/docker/       交给飞牛的 compose 工程 + 镜像 tar
#   app/ui/           桌面图标与入口（点图标用浏览器打开服务）
#   cmd/              生命周期脚本：main(start/stop/status)、install_init、upgrade_*
#   config/           privilege（跑成哪个用户）、resource（声明 docker 工程与共享目录）
#   wizard/           安装向导（这里留空，装的时候不用填任何东西）
#
# 为什么把镜像塞进 fpk：用户系统是 x86、也不一定愿意进 SSH 敲 docker load。
# 代价是包体 ~48MB，换来"应用中心点一下就能用"。
set -euo pipefail

VER="${1:?用法: bash tools/make-fpk.sh <版本号> [宿主端口，默认 3080]}"
# 端口（v0.17.2）：3000 太容易被抢（AdGuard Home、Grafana、各种 Node 应用都爱用），
# 默认改成 3080，并且"宿主端口 = 容器端口 = service_port"三处一致，
# 免得飞牛的端口检查、桌面图标 URL、compose 映射各说各话。
PORT="${2:-3080}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
IMG="$ROOT/build-img/memopad-${VER}-image.tar.gz"
OUT="$ROOT/../dist/MemoPad-v${VER}-x86.fpk"

[ -f "$IMG" ] || { echo "缺少镜像：$IMG（先跑 tools/make-image-slim.sh $VER）"; exit 1; }

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/app/docker"

# 1) 骨架：manifest / cmd / config / ui / wizard 原样复制
cp -a "$ROOT/fpk/manifest" "$ROOT/fpk/cmd" "$ROOT/fpk/config" "$ROOT/fpk/wizard" \
      "$ROOT/fpk/ICON.PNG" "$ROOT/fpk/ICON_256.PNG" "$WORK/"
cp -a "$ROOT/fpk/app/ui" "$WORK/app/"

# 2) 清单里的版本号按参数改写（避免手滑忘了改）
sed -i "s/^version *=.*/version               = ${VER}/" "$WORK/manifest"
sed -i "s/^changelog *=.*/changelog             = v${VER}/" "$WORK/manifest"
sed -i "s/^service_port *=.*/service_port          = ${PORT}/" "$WORK/manifest"
# 桌面图标点开要访问的端口，跟 service_port 保持一致
sed -i "s/\"port\": *\"[0-9]*\"/\"port\": \"${PORT}\"/" "$WORK/app/ui/config"

# 3) compose：镜像 tag 跟版本走，数据目录用飞牛的 TRIM_PKGVAR
cat > "$WORK/app/docker/docker-compose.yaml" <<YAML
version: "3.8"

services:
  memopad:
    container_name: memopad
    image: memopad:${VER}
    # 镜像由 cmd 脚本从包里 load，严禁去 registry 拉——拉不到就会拖几十秒再报"启动失败"
    pull_policy: never
    restart: unless-stopped
    ports:
      - "${PORT}:${PORT}"
    environment:
      - TZ=Asia/Shanghai
      # 容器内也监听这个端口，宿主/容器/service_port 三者一致
      - PORT=${PORT}
      # v2.2.0 飞牛统一网关：在挂进来的 target 目录下建 Unix Socket，
      # 由 trim_http_cgi 转发 /app/memopad/* 进来（官方文档要求 socket 就在 target 下）。
      # 前缀也一并传进去：网关转发时**不剥前缀**，应用得自己处理。
      - MEMOPAD_GATEWAY_SOCKET=/app/target/app.sock
      - MEMOPAD_GATEWAY_PREFIX=/app/memopad
    volumes:
      # 用 :? 会直接失败，用 :- 给默认值：万一飞牛没把 TRIM_PKGVAR 传进 compose，
      # 也不会展开成 ":/data" 这种非法挂载（那正是"执行docker-project启动失败"的经典原因）
      - "\${TRIM_PKGVAR:-/vol1/@appdata/memopad}/data:/data"
      - "\${TRIM_PKGVAR:-/vol1/@appdata/memopad}/plugins:/app/plugins"
      # 网关 socket 的落脚点。TRIM_APPDEST 本身就是应用根（/volN/@appcenter/<app>），
      # 容器里 /app/target 就对应它，写 app.sock 落地即网关要的 /var/apps/<app>/target/app.sock。
      # ★ 2.2.2 修：这里以前多拼了一层 /target，docker 会在应用根下新建一个空目录，
      #   socket 建在那儿，网关去应用根找永远找不到（症状：容器日志"已监听"、宿主没有文件）。
      # 同样必须给 :- 默认值，否则独立 docker 部署会展开成 ":/app/target" -> 挂载非法 -> 启动失败。
      - "\${TRIM_APPDEST:-/var/apps/memopad}:/app/target"
    logging:
      driver: json-file
      options:
        max-size: "5m"
        max-file: "2"
YAML

# 4) 镜像本体
cp "$IMG" "$WORK/app/docker/memopad-${VER}-image.tar.gz"

# 4.5) 关键一步（v0.17.1 修复）：飞牛要的是 app.tgz，不是裸 app/ 目录
# ------------------------------------------------------------------
# 之前这里是直接把 app/ 放进 fpk，安装时报 "解压app.tgz失败"——
# 安装器只会去找包里的 app.tgz，找不到就这一句错误，不会告诉你原因。
# 结构照 0.1.0 那个能装成功的老包来：app.tgz 里是 docker/、ui/、config/ 三样，
# 解压后直接落在 $TRIM_APPDEST 下（所以 cmd 里写 $TRIM_APPDEST/docker/... 才对）。
cp -a "$ROOT/fpk/config" "$WORK/app/"
# v0.17.3：docker 应用的 cmd 脚本要调 docker（load / compose），package 用户未必在 docker 组，
# 实测这会让 docker load 静默失败 → 镜像不在本地 → compose 拉不到 → "执行docker-project启动失败"。
# 飞牛官方论坛也确认 run-as 支持 "root"（Lucky 监听低端口就是这么改的）。
python3 - "$WORK/config/privilege" <<'PP'
import json,sys
p=sys.argv[1]; d=json.load(open(p)); d["defaults"]["run-as"]="root"
open(p,"w").write(json.dumps(d,ensure_ascii=False,indent=4))
PP
cp "$WORK/config/privilege" "$WORK/app/config/privilege"
# ustar：飞牛安装环境可能只有 busybox tar，pax/gnu 扩展头在那边容易出幺蛾子。
# 我们的路径都很短，ustar 的 100 字符限制完全够用。
# 条目名不带 ./ 前缀，和 0.1.0 那个能装的老包保持一致
tar --format=ustar -czf "$WORK/app.tgz" -C "$WORK/app" docker ui config
rm -rf "$WORK/app"
# manifest 里的 checksum 是 app.tgz 的 md5，安装器会校验
MD5_APP=$(md5sum "$WORK/app.tgz" | awk '{print $1}')
sed -i "s/^checksum *=.*/checksum              = ${MD5_APP}/" "$WORK/manifest" 2>/dev/null || true
if ! grep -q '^checksum' "$WORK/manifest"; then
  echo "checksum              = ${MD5_APP}" >> "$WORK/manifest"
fi
echo "app.tgz md5: ${MD5_APP}  ($(du -h "$WORK/app.tgz" | cut -f1))"

# 4.6) 公共片段：找镜像 + 清残留容器 + load（写日志，方便远端排障）
read -r -d '' LOAD_SNIPPET <<'SH' || true
APP_DEST="${TRIM_APPDEST:-/var/apps/memopad}"
VER="__VER__"
LOG="$APP_DEST/install.log"
mkdir -p "$APP_DEST" 2>/dev/null || true
log () { echo "[$(date '+%F %T')] $*" >> "$LOG" 2>/dev/null; }

# 镜像可能存在的位置：解压后的 app 目录、旧的 /var/apps、fpk 解包临时目录
IMG=""
for c in \
  "$APP_DEST/docker/memopad-${VER}-image.tar.gz" \
  "/var/apps/memopad/docker/memopad-${VER}-image.tar.gz" \
  "$(dirname "$0")/../docker/memopad-${VER}-image.tar.gz"; do
  [ -f "$c" ] && IMG="$c" && break
done
if [ -z "$IMG" ]; then
  # 只在自己附近找，绝不 find /vol* —— 存储池几十万文件，这一句能把安装卡到超时
  IMG=$(timeout 8 find "$APP_DEST" "$(dirname "$0")/.." "/var/apps/memopad" -maxdepth 4 \
        -name "memopad-${VER}-image.tar.gz" 2>/dev/null | head -1)
fi

# ★ v0.22 修正：飞牛的 install_init 跑在**解压 app.tgz 之前**。
#   所以镜像此刻还躺在 $(dirname $0)/app.tgz 里，上面四个候选路径都不可能命中，
#   脚本会 log "未找到镜像" 然后 exit 0 跳过 load，
#   接下来 compose 阶段按 image: memopad:<ver> + pull_policy: never 起容器 → 找不到镜像 → 回滚。
#   （0.21.0 在真机上就是这么失败的：shebang 已经全对，纯粹是镜像还没解出来。）
#   这里直接从 app.tgz 里单独抽这一个文件出来，路径确定、不依赖 find。
if [ -z "$IMG" ]; then
  # 注意路径层级：飞牛执行的是 <应用根>/cmd/install_init，
  # 所以 app.tgz 在 $(dirname $0)/.. 而不是 $(dirname $0)。两个都试，免得再踩一次。
  PKG_APP=""
  for c in "$(dirname "$0")/../app.tgz" "$(dirname "$0")/app.tgz" "$APP_DEST/app.tgz"; do
    [ -f "$c" ] && PKG_APP="$c" && break
  done
  if [ -n "$PKG_APP" ]; then
    log "app.tgz 位置: $PKG_APP"
    TMPD=$(mktemp -d 2>/dev/null || echo "/tmp/memopad-extract-$$")
    if tar -xzf "$PKG_APP" -C "$TMPD" "docker/memopad-${VER}-image.tar.gz" 2>/dev/null; then
      IMG="$TMPD/docker/memopad-${VER}-image.tar.gz"
      log "镜像从 app.tgz 中抽出: $IMG"
    else
      log "app.tgz 里没有 docker/memopad-${VER}-image.tar.gz（打包漏了？）"
      rm -rf "$TMPD" 2>/dev/null || true
      TMPD=""
    fi
  else
    log "没找到 app.tgz（在 $(dirname "$0")/.. 和 $APP_DEST 下都没有）"
  fi
fi

if [ -z "$IMG" ]; then
  log "未找到镜像文件（memopad-${VER}-image.tar.gz），本阶段跳过 load"
  exit 0
fi
log "镜像: $IMG"

# 包里这个镜像的真实 ID（取 manifest.json 的 Config 摘要）
# v2.2.1：以前只判断 tag 在不在就跳过 load。重新发同一个版本号时（2.2.0 覆盖 2.2.0），
# 本地可能躺着一个**同名但内容完全不同**的镜像，于是直接被跳过、跑的还是旧代码，
# 而且日志里只有一句"镜像已在本地，跳过 load"，看起来一切正常 —— 排查了一晚上。
# 镜像 ID 就是 config 文件的 sha256。这样新旧两种 docker save 格式都认
# （我们的镜像写 "config.json"，官方 docker save 写 "blobs/sha256/xxx"）。
pkg_image_id () {
  local path id
  path=$(tar -xOf "$IMG" manifest.json 2>/dev/null \
         | grep -o '"Config": *"[^"]*"' | head -1 \
         | sed 's/.*"Config": *"\([^"]*\)".*/\1/')
  [ -n "$path" ] || return 0
  id=$(tar -xOf "$IMG" "$path" 2>/dev/null | sha256sum | awk '{print $1}')
  [ -n "$id" ] && echo "sha256:$id"
}

LOCAL_ID=$(docker image inspect "memopad:${VER}" --format '{{.Id}}' 2>/dev/null)
PKG_ID=$(pkg_image_id)
log "本地镜像: ${LOCAL_ID:-无}"
log "包内镜像: ${PKG_ID:-读不出}"

if [ -n "$LOCAL_ID" ] && [ -n "$PKG_ID" ] && [ "$LOCAL_ID" = "$PKG_ID" ]; then
  log "镜像已在本地且内容一致，跳过 load"
else
  # 取不到包内 ID 时也走 load：多花二十几秒，比跑到旧代码上强
  OUT=$(docker load -i "$IMG" 2>&1)
  if docker image inspect "memopad:${VER}" >/dev/null 2>&1; then
    log "load 成功: $OUT"
    # load 完才清容器：万一 load 失败，现有容器还能继续跑
    docker rm -f memopad >/dev/null 2>&1 || true
  else
    log "load 失败: $OUT"
  fi
fi
# 从 app.tgz 抽出来的临时文件 load 完就没用了，47MB 不该留在 /tmp
[ -n "${TMPD:-}" ] && rm -rf "$TMPD" 2>/dev/null || true
exit 0
SH

# 5) install_init / upgrade_init / config_init / *_callback 都跑同一段"确保镜像在本地"
#    覆盖安装走的是 upgrade_* 而不是 install_*，之前只写了 install_init，
#    于是"覆盖安装"这条路上镜像从来没被 load 过——这就是 0.17.2 报"docker-project 启动失败"的直接原因。
for f in install_init install_callback upgrade_init upgrade_callback config_init config_callback; do
  # ★ 第一行必须是 shebang。0.17.3 忘了这一行，飞牛安装器 execve 会拿到 ENOEXEC，
  #   报 "exec format error" / APP_INSTALL_FAILED_INSTALL_INIT_EXCEPTION，
  #   而且因为脚本进程根本没起来，日志里连一句输出都抓不到——排查成本极高。
  { echo '#!/bin/bash'; printf '%s\n' "$LOAD_SNIPPET" | sed "s/__VER__/${VER}/"; } > "$WORK/cmd/$f"
  chmod 755 "$WORK/cmd/$f"
done

# 6) main：start 时兜底 load 一次，然后交给应用中心的 docker 工程
cat > "$WORK/cmd/main" <<'SH'
#!/bin/bash
# v0.17.3：main 不只报状态，还负责"真的把容器拉起来"。
# 飞牛的应用中心会用 docker-project 起一次；那一层失败时（镜像没就位、变量没传进来），
# 用户点"启动"走的就是这里，能自愈。
APP_DEST="${TRIM_APPDEST:-/var/apps/memopad}"
VER="__VER__"
IMG="$APP_DEST/docker/memopad-${VER}-image.tar.gz"
COMPOSE="$APP_DEST/docker/docker-compose.yaml"
LOG="$APP_DEST/install.log"
log () { echo "[$(date '+%F %T')] main $*" >> "$LOG" 2>/dev/null; }

# 镜像 ID = config 文件的 sha256（新旧两种 docker save 格式通用）
pkg_image_id () {
    local path id
    path=$(tar -xOf "$IMG" manifest.json 2>/dev/null \
           | grep -o '"Config": *"[^"]*"' | head -1 \
           | sed 's/.*"Config": *"\([^"]*\)".*/\1/')
    [ -n "$path" ] || return 0
    id=$(tar -xOf "$IMG" "$path" 2>/dev/null | sha256sum | awk '{print $1}')
    [ -n "$id" ] && echo "sha256:$id"
}

ensure_image () {
    # v2.2.1：不能只看 tag。重新发同一版本号时本地可能躺着同名旧镜像，
    # 跳过后跑的还是旧代码，而且日志看着完全正常。
    local cur want
    cur=$(docker image inspect "memopad:${VER}" --format '{{.Id}}' 2>/dev/null)
    want=$(pkg_image_id)
    if [ -n "$cur" ] && [ -n "$want" ] && [ "$cur" = "$want" ]; then
        return 0
    fi
    [ -f "$IMG" ] || { log "缺少镜像文件 $IMG"; return 1; }
    docker load -i "$IMG" >>"$LOG" 2>&1 || return 1
    docker image inspect "memopad:${VER}" >/dev/null 2>&1
}

is_running () {
    docker inspect memopad 2>/dev/null | grep -q '"Status": "running",'
}

case "$1" in
start)
    ensure_image || true
    if [ -f "$COMPOSE" ]; then
        # -p 固定项目名，避免飞牛用目录名当项目名导致容器重复
        docker compose -p memopad -f "$COMPOSE" up -d >>"$LOG" 2>&1 || log "compose up 失败"
    fi
    # v2.2.0 统一网关：框架不会把 ui/config 里的 gatewayPrefix/gatewaySocket
    # 写进 appcenter.app_service 表（社区实测），也不保证调 install_callback，
    # 但 start 一定会被调，所以在这里补注册。
    # 放后台：要等容器把 socket 建出来才重启 trim_http_cgi，不能卡住应用中心。
    if [ -x "$APP_DEST/cmd/gateway_register.sh" ]; then
        ( setsid "$APP_DEST/cmd/gateway_register.sh" >>"${TRIM_PKGVAR:-/vol1/@appdata/memopad}/gateway.log" 2>&1 & ) \
            || log "网关注册脚本未能拉起（不影响应用启动，网关入口可能仍是 404）"
    fi
    exit 0
    ;;
stop)
    if [ -f "$COMPOSE" ]; then
        docker compose -p memopad -f "$COMPOSE" down >>"$LOG" 2>&1 || true
    fi
    exit 0
    ;;
status)
    is_running && exit 0 || exit 3
    ;;
*)
    exit 1
    ;;
esac
SH
sed -i "s/__VER__/${VER}/" "$WORK/cmd/main"
chmod +x "$WORK/cmd/main" "$WORK/cmd/install_init"

# 6.5) 打包前体检（v0.17.4）：shebang + 语法 + 可执行位，任何一个不合格直接停
chmod 755 "$WORK"/cmd/* 2>/dev/null || true
for f in "$WORK"/cmd/*; do
  head -c 2 "$f" | grep -q '#!' || { echo "❌ $(basename "$f") 缺 shebang"; exit 1; }
  bash -n "$f" || { echo "❌ $(basename "$f") 语法错误"; exit 1; }
  [ -x "$f" ] || { echo "❌ $(basename "$f") 没有可执行位"; exit 1; }
done
echo "cmd 体检通过：$(ls "$WORK/cmd" | wc -l) 个脚本，shebang / 语法 / 权限全部正常"

# 7) 打包：外层也是 gzip tar（后缀 .fpk）。用 ustar 保证安装器能解
# 顶层条目显式列出（跟 0.1.0 老包一致）：不带 ./ 前缀，空目录 wizard 也保留
tar --format=ustar -czf "$OUT" -C "$WORK" app.tgz cmd config wizard manifest ICON.PNG ICON_256.PNG
echo "FPK 完成：$OUT"
ls -lh "$OUT"
