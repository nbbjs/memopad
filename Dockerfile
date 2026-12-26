# ---------- 1. 构建前端 ----------
FROM node:22-alpine AS web-builder
WORKDIR /app/web
COPY web/package*.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

# ---------- 2. 安装后端依赖（better-sqlite3 需要编译工具兜底） ----------
FROM node:22-bookworm-slim AS server-deps
WORKDIR /app/server
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
COPY server/package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund

# ---------- 3. 运行时 ----------
FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    MEMOPAD_DATA=/data \
    MEMOPAD_WEB=/app/web/dist \
    MEMOPAD_PLUGINS=/app/plugins \
    MEMOPAD_PLUGIN_STORE=/app/plugin-store \
    TZ=Asia/Shanghai

COPY --from=server-deps /app/server/node_modules ./server/node_modules
COPY server/package.json ./server/package.json
COPY server/src ./server/src
COPY --from=web-builder /app/web/dist ./web/dist
# 附带的插件放 plugin-store，**不能**放 /app/plugins：
# 后者在 compose 里被宿主机空目录挂载，镜像里那层会被整个盖掉，
# 表现为全新安装后插件列表为空、顶栏「扩展」入口不出现。
# 启动时 seedPluginsFromStore() 再把它们复制成普通插件。
COPY plugins ./plugin-store

# 协议：随镜像分发，缺失时构建产物里也能找到条款（MITNC-1.0 = MIT + NO CLAUDE，见 LICENSE）
COPY LICENSE README.md ./

RUN mkdir -p /data
VOLUME ["/data"]
EXPOSE 3000

WORKDIR /app/server
CMD ["npx", "tsx", "src/index.ts"]
