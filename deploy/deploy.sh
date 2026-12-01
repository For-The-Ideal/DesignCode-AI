#!/usr/bin/env bash
# DesignCode-AI 服务器发布入口（唯一入口：本地改这个文件，服务器就跟着变）
#   bash deploy/deploy.sh                全量：拉代码 + 编译后端 + 构建前端 + 重启 + 自检
#   bash deploy/deploy.sh --frontend     只改前端：拉代码 + 依赖 + 构建 + 重启前端
#   bash deploy/deploy.sh --backend      只改后端：拉代码 + 编译 + 重启后端
#   bash deploy/deploy.sh --no-pull      不拉代码，只按上面的方式重新构建
# 可组合：bash deploy/deploy.sh --frontend --no-pull
set -uo pipefail

# 先把自己拷到 /tmp 再执行：git reset 会覆盖仓库里的脚本，不能边改边跑
if [ -z "${DEPLOY_REEXEC:-}" ]; then
  export DEPLOY_REEXEC=1
  export DEPLOY_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
  cp "${BASH_SOURCE[0]}" /tmp/designcode-deploy.sh
  exec bash /tmp/designcode-deploy.sh "$@"
fi

ROOT="${DEPLOY_ROOT:-/root/DesignCode-AI}"
cd "$ROOT" || { echo "!!! 目录不存在: $ROOT"; exit 1; }
# shellcheck disable=SC1091
source "$ROOT/deploy/versions.env"

MODE=all
NOPULL=0
for a in "$@"; do
  case "$a" in
    --frontend) MODE=frontend ;;
    --backend)  MODE=backend ;;
    --no-pull)  NOPULL=1 ;;
    -h|--help)  sed -n '2,7p' "$ROOT/deploy/deploy.sh"; exit 0 ;;
    *) echo "未知参数: $a（可用: --frontend --backend --no-pull）"; exit 1 ;;
  esac
done

step() { echo; echo "===== $* ====="; }

# 等 MySQL 真正开始监听：起库后 InnoDB 恢复可能要几十秒，固定 sleep 不可靠
wait_mysql() {
  local i=0
  while [ $i -lt 30 ]; do
    ss -tlnp 2>/dev/null | grep -q ':3306 ' && return 0
    i=$((i + 1))
    sleep 2
  done
  return 1
}

# 等 systemd 单元进入 active：activating 是启动中/自动重启，不是失败
wait_active() {
  local u="$1" i=0
  while [ $i -lt 30 ]; do
    [ "$(systemctl is-active "$u" 2>/dev/null)" = "active" ] && return 0
    i=$((i + 1))
    sleep 2
  done
  return 1
}

# 等接口返回 200：systemd active 不等于端口已就绪（后端还要跑 AutoMigrate / 种子数据）
# 输出最后一次状态码；成功返回 0
wait_http() {
  local i=0 code=000
  while [ $i -lt 30 ]; do
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$1" 2>/dev/null)
    [ -n "$code" ] || code=000
    [ "$code" = "200" ] && { echo "$code"; return 0; }
    i=$((i + 1))
    sleep 2
  done
  echo "$code"
  return 1
}

# 等“端口真正的监听者”就是本单元的主进程：
# Type=simple 启动瞬间就算 active，端口若被野进程占着，主进程稍后才 bind 失败退出，
# 只看 is-active 会把失败误判成成功（旧进程还占着端口对外回 200）
wait_port_owner() {
  local u="$1" port="$2" i=0 main pid
  while [ $i -lt 30 ]; do
    main=$(systemctl show -p MainPID --value "$u" 2>/dev/null)
    pid=$(ss -tlnp 2>/dev/null | grep ":$port " | grep -o 'pid=[0-9]*' | head -1 | cut -d= -f2)
    if [ -n "$main" ] && [ "$main" != "0" ] && [ -n "$pid" ] && [ "$pid" = "$main" ]; then
      return 0
    fi
    i=$((i + 1))
    sleep 1
  done
  echo "  !!! $u 没能接管端口 $port：监听者 pid=${pid:-无}，单元 MainPID=${main:-0}"
  journalctl -u "$u" -n 8 --no-pager 2>/dev/null | sed 's/^/    /'
  return 1
}

install_node() {
  local want="v$NODE_VERSION"
  if [ -x "$NODE_HOME/bin/node" ] && [ "$("$NODE_HOME/bin/node" -v 2>/dev/null)" = "$want" ]; then
    echo "Node $want 已就绪 ($NODE_HOME)"
    return 0
  fi
  echo ">>> 安装 Node $want -> $NODE_HOME"
  local tgz="node-$want-linux-x64.tar.gz" base
  rm -f "/tmp/$tgz"
  for base in https://cdn.npmmirror.com/binaries/node https://nodejs.org/dist; do
    curl -fsSL --retry 3 -o "/tmp/$tgz" "$base/$want/$tgz" && break
    echo "  下载失败: $base"
  done
  [ -s "/tmp/$tgz" ] || { echo "!!! Node 下载失败"; return 1; }
  rm -rf "$NODE_HOME" && mkdir -p "$NODE_HOME"
  tar -xzf "/tmp/$tgz" -C "$NODE_HOME" --strip-components=1 || return 1
  echo 'export PATH=/usr/local/node/bin:/usr/local/go/bin:$PATH' > /etc/profile.d/designcode.sh
  "$NODE_HOME/bin/node" -v || return 1
}

sync_units() {
  local n
  for n in designcode-api designcode-frontend; do
    ln -sfn "$ROOT/deploy/$n.service" "/etc/systemd/system/$n.service"
  done
  systemctl daemon-reload
  systemctl enable designcode-api designcode-frontend >/dev/null 2>&1 || true
  ls -l /etc/systemd/system/designcode-*.service
}

# npm 有时跳过 optional 依赖，缺平台包时直接解压安装
ensure_oxc() {
  local pkg="$1" ver="$2" dir="node_modules/$1" tmp
  [ -d "$dir" ] && { echo "  ok  $pkg"; return 0; }
  tmp=$(mktemp -d)
  ( cd "$tmp" && npm pack "$pkg@$ver" >/dev/null 2>&1 && tar -xzf ./*.tgz ) \
    || { echo "  !!! 下载失败 $pkg@$ver"; rm -rf "$tmp"; return 1; }
  mkdir -p "$(dirname "$dir")"
  rm -rf "$dir"
  mv "$tmp/package" "$dir"
  rm -rf "$tmp"
  echo "  ok  $pkg (解压安装)"
}

step "0 版本对齐"
install_node || exit 1
export PATH="$NODE_HOME/bin:$GO_HOME/bin:$PATH"
node -v; npm -v; go version || { echo "!!! go 未安装"; exit 1; }

# 生产配置已移出仓库（密钥不进公开 git），改由服务器 /etc 下维护。
# 必须在 step 1 的 git reset 之前迁移：reset 会把仓库里的旧配置文件删掉。
if [ "$MODE" != "frontend" ]; then
  step "0.5 生产配置外置（密钥不进仓库）"
  CONF=/etc/designcode/config.prod.yaml
  if [ -f "$CONF" ]; then
    echo "  ok  $CONF"
  elif [ -f "$ROOT/frontend_api/config.prod.yaml" ]; then
    mkdir -p /etc/designcode
    cp "$ROOT/frontend_api/config.prod.yaml" "$CONF"
    chmod 600 "$CONF"
    echo "  ok  已从仓库旧文件迁移到 $CONF（原文件将在拉代码时移除）"
  else
    echo "!!! 缺少 $CONF，仓库里也没有旧文件可迁移"
    echo "    从本地传一份：scp config.prod.yaml root@服务器:/etc/designcode/"
    exit 1
  fi
fi

if [ "$NOPULL" = "1" ]; then
  step "1 跳过 git（--no-pull）"
else
  step "1 拉取github代码（服务器不做任何手工改动）"
  git fetch origin main && git reset --hard origin/main || { echo "!!! git 失败"; exit 1; }
  git log --oneline -1
fi

step "2 同步 systemd 单元（软链到仓库）"
sync_units

if [ "$MODE" != "frontend" ]; then
  step "3 编译后端"
  cd "$ROOT/frontend_api" || exit 1
  go build -trimpath -ldflags="-s -w" -o server.new ./cmd/server || { echo "!!! 后端编译失败"; exit 1; }
  mv -f server.new server
  ls -lh server | awk '{print "  server", $5}'
else
  step "3 跳过后端编译（--frontend）"
fi

if [ "$MODE" != "backend" ]; then
  step "4 安装前端依赖"
  cd "$ROOT/frontend" || exit 1
  rm -rf node_modules .nuxt
  npm ci --include=optional --no-audit --no-fund \
    || echo ">>> npm ci 退出码非 0（postinstall 可能失败），继续检查依赖树"

  OXV=$(node -p "require('./package.json').optionalDependencies['@oxc-parser/binding-linux-x64-gnu']" 2>/dev/null || echo "0.156.0")
  echo "  oxc 平台包版本: $OXV"
  ensure_oxc "@oxc-parser/binding-linux-x64-gnu" "$OXV"
  ensure_oxc "@oxc-transform/binding-linux-x64-gnu" "$OXV"
  ensure_oxc "@oxc-minify/binding-linux-x64-gnu" "$OXV"
  node --input-type=module -e "await import('oxc-parser');console.log('  oxc native ok')" \
    || { echo "!!! 原生绑定仍缺失"; exit 1; }

  step "5 构建前端（期间停 MySQL 腾内存）"
  systemctl stop mysqld 2>/dev/null || true
  npm run build
  rc=$?
  systemctl start mysqld 2>/dev/null || true
  # 库没就绪就重启后端会让它 crash-loop（表现就是一直 activating），先等 3306
  if wait_mysql; then
    echo "  MySQL 3306 正常"
  else
    echo "  !!! MySQL 60s 内未监听 3306"
  fi
  [ $rc -eq 0 ] || { echo "!!! 前端构建失败 rc=$rc"; exit $rc; }
  ls -lh .output/server/index.mjs
else
  step "4-5 跳过前端构建（--backend）"
fi

step "6 重启并自检（模式: $MODE）"
case "$MODE" in
  backend)  UNITS="designcode-api" ;;
  frontend) UNITS="designcode-frontend" ;;
  *)        UNITS="designcode-api designcode-frontend" ;;
esac
# 清掉历史失败计数：连续崩溃过的单元可能被 StartLimit 锁在 failed，restart 会被拒
systemctl reset-failed $UNITS 2>/dev/null || true
systemctl restart $UNITS

OK=1
# 等目标单元真正 active 再判：Type=simple 启动瞬间是 activating，
# 后端还要连库、AutoMigrate、灌种子数据、恢复残留任务，固定 sleep 4 会误报
for u in $UNITS; do
  if wait_active "$u"; then
    printf '  %-22s active\n' "$u"
    case "$u" in
      designcode-api)      PT=8888 ;;
      designcode-frontend) PT=3000 ;;
      *)                   PT="" ;;
    esac
    # active 不代表端口是自己的：8888 被旧进程占着时新进程会 bind 失败后自动重启
    if [ -n "$PT" ] && ! wait_port_owner "$u" "$PT"; then
      OK=0
    fi
  else
    printf '  %-22s %s（60s 未就绪）\n' "$u" "$(systemctl is-active "$u" 2>/dev/null)"
    echo "  !!! $u 不是 active：journalctl -u $u -n 60 --no-pager"
    # 端口若被非本单元的进程占着，新进程会一直起不来，这里直接把占用者打出来
    case "$u" in
      designcode-api)      ss -tlnp 2>/dev/null | grep ':8888 ' ;;
      designcode-frontend) ss -tlnp 2>/dev/null | grep ':3000 ' ;;
    esac
    OK=0
  fi
done
# 非本次重启的单元只看状态，不阻塞（例如 --frontend 时后端可能本来就没起）
for u in designcode-api designcode-frontend; do
  case " $UNITS " in
    *" $u "*) ;;
    *) printf '  %-22s %s\n' "$u" "$(systemctl is-active "$u")" ;;
  esac
done

if [ "$MODE" != "frontend" ]; then
  c=$(wait_http http://127.0.0.1:8888/api/v1/config/options) || OK=0
  echo "  backend  :$c"
fi
if [ "$MODE" != "backend" ]; then
  c=$(wait_http http://127.0.0.1:3000) || OK=0
  echo "  frontend :$c"
fi
c=$(wait_http http://127.0.0.1/) || OK=0
echo "  gateway  :$c"

if nginx -T 2>/dev/null | grep -q 'proxy_pass http://127.0.0.1:8888'; then
  echo '  api 路由 :已配置 -> 8888'
else
  echo '  api 路由 :!! 未配置'
  OK=0
fi

case "$MODE" in
  frontend) NAME="前端" ;;
  backend)  NAME="后端" ;;
  *)        NAME="全量" ;;
esac

echo
echo "=================================================="
if [ "$OK" = "1" ]; then
  echo "  $NAME部署成功"
  echo "=================================================="
else
  echo "  $NAME部署失败 —— 检查上面非 200 或标 !!! 的项"
  echo "=================================================="
  exit 1
fi
