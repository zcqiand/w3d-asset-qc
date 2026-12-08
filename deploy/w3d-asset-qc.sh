#!/bin/sh
# Usage: w3d-asset-qc.sh <DOCKER_USERNAME> <DOCKER_PASSWORD> [VERSION]
#
# 由 .github/workflows/ci.yml 的 deploy job 远程调用：
#   ssh deploy@vps -- cd /home/deploy/w3d-asset-qc
#                    && sh w3d-asset-qc.sh $DOCKER_USERNAME $DOCKER_PASSWORD $VERSION
# 环境变量：LLM_API_KEY 可选（CI 自 secret 经 envs 转发）。
#   本仓降级语义（区别于 harness-textrpg 的 fail-fast）：LLM_API_KEY 空/缺不 fail，
#   后端 detector 走规则判定，AI 缺陷归类 unavailable（探活不受影响）；
#   也不兜底假值（suite 禁 env 兜底纪律），运维实值永不覆盖。
#   （GitHub Secrets 灌法纪律：gh secret set 禁 `--body=-`——`-` 是字面值非 stdin，
#   2026-12-03 print 首航实锤；multiline 走 stdin 形式省略 --body，用后即删。）
#
# agent 家族部署形态（docs/families/agent.md，2026-12-07 w3d 段裁定 5316/5416），
# web+api 双容器仓（w3d-terrain-generator 同款）：
#   web 容器（nginx 静态，容器内 :80）→ host 127.0.0.1:5316（web 段）
#   api 容器（Fastify/tsx，host=container）→ host 127.0.0.1:5416（api 段）
#   vhost wqc.xiangru.uk：/ → web 容器，/api/ → api 容器
#
# 与 w3d-terrain-generator.sh 的差异：
#   - env-file 五键：APP_PORT=5416 + LLM 四键（LLM_MODE/LLM_BASE_URL/LLM_MODEL
#     家族缺省 + LLM_API_KEY 自 CI secret 转发，空/缺不 fail——降级语义，
#     「空值/占位 upsert」家族形状保留）
#   - vhost /api/ 配 client_max_body_size 64m（POST /api/qc multipart 64MB
#     上限；nginx 默认 1m 会 413，expense 首航指纹）
#   - 探活 /api/health（{"ok":true,"mode":"asset-qc"}）+ web 静态首页（200），各 120s
#
# 前置: deploy 用户需在 docker 组中(sudo usermod -aG docker deploy)；
#       sudoers 放 nginx + systemctl reload + !requiretty（家族既有）。

set -eu

USERNAME="${1:-}"
PASSWORD="${2:-}"
VERSION="${3:-latest}"
IMAGE_API="${USERNAME}/w3d-asset-qc-api:${VERSION}"
IMAGE_WEB="${USERNAME}/w3d-asset-qc-web:${VERSION}"
BASE="/home/deploy/w3d-asset-qc"
API_PORT=5416
WEB_PORT=5316
CONTAINER_API="w3d-asset-qc-api"
CONTAINER_WEB="w3d-asset-qc-web"

NGINX_DOMAIN="${NGINX_DOMAIN:-wqc.xiangru.uk}"
NGINX_CERT_BASENAME="${NGINX_CERT_BASENAME:-xiangru-uk}"

if [ -z "$USERNAME" ] || [ -z "$PASSWORD" ]; then
  echo "Usage: $0 <DOCKER_USERNAME> <DOCKER_PASSWORD> [VERSION]" >&2
  exit 2
fi

# env-file 自举/补键：键集合 = APP_PORT（家族契约 prod 值 5416）+ LLM 四键
# （LLM_MODE/LLM_BASE_URL/LLM_MODEL 家族缺省值；LLM_API_KEY 自 CI secret 经
# env 转发——空/缺不 fail，降级语义：无 key 走规则判定，AI 面读数保留。
# 禁 env 兜底假值：LLM_API_KEY 不写占位串，缺即空行；upsert-if-empty/placeholder
# 家族形状——运维手工改过的实值保留，仅缺失或值为空/占位时补写）。
ENV_FILE="$BASE/w3d-asset-qc.env"
LLM_MODE_PROD="live"
LLM_BASE_URL_PROD="https://api.minimaxi.com/v1"
LLM_MODEL_PROD="MiniMax-M2.5"
upsert_env() {
  key="$1"
  val="$2"
  if grep -q "^${key}=" "$ENV_FILE"; then
    cur="$(sed -n "s/^${key}=//p" "$ENV_FILE" | head -n 1)"
    case "$cur" in
      ""|"changeme"|"placeholder")
        sed -i "s|^${key}=.*|${key}=${val}|" "$ENV_FILE"
        ;;
    esac
  else
    printf '%s=%s\n' "$key" "$val" >> "$ENV_FILE"
  fi
}
if [ ! -f "$ENV_FILE" ]; then
  echo "→ bootstrapping $ENV_FILE（五键：APP_PORT + LLM 四键）"
  umask 077
  {
    printf 'APP_PORT=%s\n' "$API_PORT"
    printf 'LLM_MODE=%s\n' "$LLM_MODE_PROD"
    printf 'LLM_BASE_URL=%s\n' "$LLM_BASE_URL_PROD"
    printf 'LLM_MODEL=%s\n' "$LLM_MODEL_PROD"
    printf 'LLM_API_KEY=%s\n' "${LLM_API_KEY:-}"
  } > "$ENV_FILE"
  chown deploy:deploy "$ENV_FILE" 2>/dev/null || true
  chmod 600 "$ENV_FILE"
else
  umask 077
  upsert_env APP_PORT "$API_PORT"
  upsert_env LLM_MODE "$LLM_MODE_PROD"
  upsert_env LLM_BASE_URL "$LLM_BASE_URL_PROD"
  upsert_env LLM_MODEL "$LLM_MODEL_PROD"
  upsert_env LLM_API_KEY "${LLM_API_KEY:-}"
  chmod 600 "$ENV_FILE" 2>/dev/null || true
fi

# nginx vhost 重渲染（每次 deploy 都跑；模板总从 main 拉最新——
# VPS 本地老模板会渲染出老端口全家族 502，2026-09-03 事故纪律）
NGINX_SITES_AVAILABLE="/etc/nginx/sites-available"
NGINX_SITES_ENABLED="/etc/nginx/sites-enabled"
NGINX_VHOST_FILE="${NGINX_SITES_AVAILABLE}/${NGINX_DOMAIN}"
NGINX_VHOST_LINK="${NGINX_SITES_ENABLED}/${NGINX_DOMAIN}"
NGINX_TEMPLATE="${BASE}/nginx-vps.conf.example"

echo "→ fetching nginx-vps.conf.example template (always fresh from main)"
curl -fsSL "https://raw.githubusercontent.com/zcqiand/w3d-asset-qc/refs/heads/main/deploy/nginx-vps.conf.example" -o "${NGINX_TEMPLATE}"

# 渲染到临时文件 —— sed 顺序：cert 归一化规则必须排在 <domain> 通配之前
# （先替换 <domain> 会把 cert 路径占位符一并吃掉，2026-09-03 事故根因）。
TMP_VHOST="$(mktemp -t vpstpl.XXXXXX)"
sed \
  -e "s|/etc/nginx/ssl/<domain>\.crt|/etc/nginx/ssl/${NGINX_CERT_BASENAME}.cert|g" \
  -e "s|/etc/nginx/ssl/<domain>\.key|/etc/nginx/ssl/${NGINX_CERT_BASENAME}.key|g" \
  -e "s|<domain>|${NGINX_DOMAIN}|g" \
  "${NGINX_TEMPLATE}" > "${TMP_VHOST}"

if [ -e "${NGINX_VHOST_FILE}" ] && diff -q "${TMP_VHOST}" "${NGINX_VHOST_FILE}" >/dev/null 2>&1; then
  echo "→ nginx vhost ${NGINX_VHOST_FILE} unchanged, skip"
  rm -f "${TMP_VHOST}"
else
  echo "→ rendering nginx vhost ${NGINX_VHOST_FILE} (domain=${NGINX_DOMAIN} cert=${NGINX_CERT_BASENAME})"
  if [ -w "${NGINX_SITES_AVAILABLE}" ]; then
    cp "${TMP_VHOST}" "${NGINX_VHOST_FILE}"
  else
    sudo cp "${TMP_VHOST}" "${NGINX_VHOST_FILE}" \
      || { echo "ERROR: sudo cp ${NGINX_VHOST_FILE} failed"; rm -f "${TMP_VHOST}"; exit 1; }
  fi
  if [ -w "${NGINX_SITES_ENABLED}" ]; then
    ln -sf "${NGINX_VHOST_FILE}" "${NGINX_VHOST_LINK}"
  else
    sudo ln -sf "${NGINX_VHOST_FILE}" "${NGINX_VHOST_LINK}" \
      || { echo "ERROR: sudo ln ${NGINX_VHOST_LINK} failed"; rm -f "${TMP_VHOST}"; exit 1; }
  fi
  rm -f "${TMP_VHOST}"
  echo "→ nginx -t"
  sudo nginx -t
  echo "→ systemctl reload nginx"
  sudo systemctl reload nginx
  echo "✓ nginx reloaded"
fi

echo "→ image: $IMAGE_API / $IMAGE_WEB"
echo "→ docker login"
printf '%s' "$PASSWORD" | docker login -u "$USERNAME" --password-stdin

echo "→ docker pull (api + web)"
docker pull "$IMAGE_API"
docker pull "$IMAGE_WEB"

echo "→ docker stop & rm $CONTAINER_API $CONTAINER_WEB"
docker stop "$CONTAINER_API" 2>/dev/null || true
docker rm "$CONTAINER_API" 2>/dev/null || true
docker stop "$CONTAINER_WEB" 2>/dev/null || true
docker rm "$CONTAINER_WEB" 2>/dev/null || true

echo "→ docker run api (host=container=$API_PORT, env-file 五键, 无数据卷)"
docker run -d \
  --name "$CONTAINER_API" \
  --restart unless-stopped \
  -p "127.0.0.1:${API_PORT}:${API_PORT}" \
  --env-file "$ENV_FILE" \
  "$IMAGE_API"

echo "→ docker run web (容器 :80 → host $WEB_PORT)"
docker run -d \
  --name "$CONTAINER_WEB" \
  --restart unless-stopped \
  -p "127.0.0.1:${WEB_PORT}:80" \
  "$IMAGE_WEB"

echo "→ docker image prune"
docker image prune -f

echo "→ docker ps"
docker ps --filter name="$CONTAINER_API"
docker ps --filter name="$CONTAINER_WEB"

# 健康检查：/api/health 探 200 且 body 含 "ok":true（家族探活契约）。
# 容器死亡提前终止循环，立刻报失败。
i=0
while [ $i -lt 120 ]; do
  if wget --tries=1 --timeout=3 -qO- "http://127.0.0.1:${API_PORT}/api/health" 2>/dev/null | grep -q '"ok":true'; then
    echo "→ /api/health {\"ok\":true,...} (host 127.0.0.1:${API_PORT}) after ${i}s"
    break
  fi
  if ! docker inspect --format='{{.State.Running}}' "$CONTAINER_API" 2>/dev/null | grep -q true; then
    echo "→ api container not running, logs:"
    docker logs --tail 30 "$CONTAINER_API"
    exit 1
  fi
  i=$((i+1))
  sleep 1
done
if [ $i -ge 120 ]; then
  echo "→ /api/health 仍未 {\"ok\":true}（120s 上限）, logs:"
  docker logs --tail 30 "$CONTAINER_API"
  exit 1
fi

# web 静态探活：同款 120s 循环
i=0
while [ $i -lt 120 ]; do
  if wget --tries=1 --timeout=3 -q "http://127.0.0.1:${WEB_PORT}/" -O /dev/null 2>/dev/null; then
    echo "→ web / 200 (host 127.0.0.1:${WEB_PORT}) after ${i}s"
    break
  fi
  if ! docker inspect --format='{{.State.Running}}' "$CONTAINER_WEB" 2>/dev/null | grep -q true; then
    echo "→ web container not running, logs:"
    docker logs --tail 30 "$CONTAINER_WEB"
    exit 1
  fi
  i=$((i+1))
  sleep 1
done
if [ $i -ge 120 ]; then
  echo "→ web / 仍未 200（120s 上限）, logs:"
  docker logs --tail 30 "$CONTAINER_WEB"
  exit 1
fi

echo "→ deploy done at $(date -u)"
