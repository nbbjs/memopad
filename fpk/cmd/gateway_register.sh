#!/bin/bash
# ==================================================================
# 飞牛统一网关：把 /app/memopad 注册到应用中心的路由表（v2.2.0）
# ------------------------------------------------------------------
# 为什么要这个脚本：
#   官方文档说在 app/ui/config 里写 gatewayPrefix + gatewaySocket 就行，
#   但社区实测（fnOS 论坛 tid=67436，2026-07）框架安装时**不会**把这两个
#   字段写进 appcenter.app_service 表，结果 /app/<appname> 一直 404。
#   而 install_callback 也确认过没被框架调用。
#   唯一稳定被调用的时机是 cmd/main 的 start，所以放在这里补。
#
# 为什么写完要重启 trim_http_cgi：
#   网关进程启动时扫描 app_service 建路由表，不重启不会重新扫。
#   而且它建路由时会去 connect socket，**socket 不存在就跳过**，
#   所以要等容器把 /app/target/app.sock 建出来再重启。
#
# 全程幂等 + 全程不阻断：任何一步失败都只记日志，绝不让应用起不来。
# ==================================================================

APP_NAME="memopad"
GW_PREFIX="/app/memopad"
GW_SOCKET="/var/apps/${APP_NAME}/target/app.sock"
LOG_DIR="${TRIM_PKGVAR:-/vol1/@appdata/memopad}"
LOG="$LOG_DIR/gateway.log"

mkdir -p "$LOG_DIR" 2>/dev/null
log() { echo "[$(date '+%F %T')] $*" >>"$LOG" 2>/dev/null; echo "[gateway] $*"; }

# 依次尝试几种身份访问 PostgreSQL（飞牛用 peer auth，root 未必直连得上）
psql_one() {
  local sql="$1"
  command -v psql >/dev/null 2>&1 || return 1
  psql -U postgres -d appcenter -tAc "$sql" >>"$LOG" 2>&1 && return 0
  su postgres -c "psql -d appcenter -tAc \"$sql\"" >>"$LOG" 2>&1 && return 0
  sudo -u postgres psql -d appcenter -tAc "$sql" >>"$LOG" 2>&1 && return 0
  return 1
}

register() {
  log "开始注册网关入口 ${GW_PREFIX} → ${GW_SOCKET}"

  local cur
  cur=$(psql_one "SELECT coalesce(gateway_socket,'') FROM app_service WHERE app_id IN (SELECT id FROM app WHERE app_name='${APP_NAME}') LIMIT 1" 2>/dev/null | tr -d '[:space:]')

  if [ -z "$cur" ]; then
    log "读不到现有值（可能没有 psql 权限或记录不存在），仍然尝试写入"
  else
    log "当前 gateway_socket='$cur'"
    if [ "$cur" = "$GW_SOCKET" ]; then
      log "已经是目标值，跳过写入"
      return 0
    fi
  fi

  local sql="UPDATE app_service SET gateway_socket='${GW_SOCKET}', gateway_prefix='${GW_PREFIX}' WHERE app_id IN (SELECT id FROM app WHERE app_name='${APP_NAME}') AND (gateway_socket IS NULL OR gateway_socket='' OR gateway_socket<>'${GW_SOCKET}')"
  if psql_one "$sql"; then
    log "写入成功"
    return 0
  fi

  log "写入失败。手工修复命令（在 NAS 的 ssh 里以 root 执行）："
  log "  sudo -u postgres psql -d appcenter -c \"UPDATE app_service SET gateway_socket='${GW_SOCKET}', gateway_prefix='${GW_PREFIX}' WHERE app_id IN (SELECT id FROM app WHERE app_name='${APP_NAME}');\""
  log "  sudo systemctl restart trim_http_cgi"
  return 1
}

restart_gateway() {
  log "重启 trim_http_cgi 让路由生效"
  systemctl restart trim_http_cgi >>"$LOG" 2>&1 \
    || service trim_http_cgi restart >>"$LOG" 2>&1 \
    || { log "重启失败，请手工执行：sudo systemctl restart trim_http_cgi"; return 1; }
  log "已重启"
}

# 等 socket 出现：容器刚被 appcenter 拉起，建 socket 需要几秒到几十秒
wait_socket() {
  local i=0
  while [ $i -lt 60 ]; do
    if [ -S "$GW_SOCKET" ]; then
      log "socket 已就绪：$GW_SOCKET"
      return 0
    fi
    sleep 2
    i=$((i + 1))
  done
  log "等 ${GW_SOCKET} 超时（120s）。容器可能没起来，或 target 挂载没生效"
  log "排查：ls -l /var/apps/${APP_NAME}/target/ ；docker logs memopad --tail 50"
  return 1
}

main() {
  local wrote=0
  register && wrote=1
  # 只有真的写了/需要生效时才重启，避免每次开机都抖一下网关
  if wait_socket; then
    if [ "$wrote" = "1" ] || [ "$1" = "force" ]; then
      restart_gateway
    else
      log "socket 就绪，无需重启网关"
    fi
  fi
  log "结束"
}

case "$1" in
  force)  main force ;;
  *)      main ;;
esac
