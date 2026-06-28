# 番茄看板 部署指南

## 项目说明

番茄看板是一个集番茄钟计时器 + 看板任务管理 + 艾森豪威尔四象限于一体的效率工具。Node.js + Express 后端，better-sqlite3 数据库，JWT 认证，支持 SSE 多页面实时同步，前端为单文件 HTML（Vanilla JS）。

此应用通过子域名 `https://kanban.zelab.top/` 访问。

## 1. 准备工作

### 1.1 服务器要求

已安装 1Panel + Docker + OpenResty（详见根目录 `DEPLOY.md`）。

### 1.2 DNS 配置

在域名 DNS 管理后台添加一条 A 记录：

| 主机记录 | 记录类型 | 记录值 |
|---------|---------|--------|
| `kanban` | A | `<服务器公网IP>` |

> 如果使用 CDN（如 Cloudflare），SSL 证书申请期间需关闭橙色云朵（仅 DNS 模式）。

### 1.3 端口规划

| 环境 | 内部端口 | 宿主机端口 |
|------|---------|-----------|
| 容器内 | 3000 | — |
| 宿主机 | — | 3005 |

> 不与现有端口（3001-3004）冲突，详见根目录 `DEPLOY.md`。

## 2. 上传项目文件

### 2.1 创建目录

```bash
mkdir -p /opt/pomodoro-kanban
```

### 2.2 上传文件

在本地项目根目录执行：

```bash
scp -r \
  index.html \
  logo.png \
  server/ \
  root@<服务器IP>:/opt/pomodoro-kanban/
```

> 不需要上传 `data/`、`node_modules/`、`docs/`、`.superpowers/` 目录。

## 3. 创建 Dockerfile 与 docker-compose.yml

> better-sqlite3 是 C++ 原生模块，需要编译环境。使用 Docker 多阶段构建在容器内完成编译。

### 3.1 Dockerfile

在服务器上创建 `/opt/pomodoro-kanban/Dockerfile`：

```bash
cat > /opt/pomodoro-kanban/Dockerfile << 'DOCKERFILE_EOF'
FROM node:22-alpine

# better-sqlite3 编译依赖
RUN apk add --no-cache python3 make g++

WORKDIR /app

# 安装依赖（利用 Docker 层缓存）
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev

# 复制应用代码
COPY server/ ./
COPY index.html logo.png /app/

# 数据目录（通过 volume 挂载持久化）
RUN mkdir -p /app/data

EXPOSE 3000

CMD ["node", "server.js"]
DOCKERFILE_EOF
```

### 3.2 .dockerignore

```bash
cat > /opt/pomodoro-kanban/.dockerignore << 'EOF'
node_modules
data
docs
.superpowers
graphify-out
.git
.gitignore
*.md
EOF
```

### 3.3 docker-compose.yml

```bash
cat > /opt/pomodoro-kanban/docker-compose.yml << 'COMPOSE_EOF'
services:
  kanban:
    build: .
    container_name: pomodoro-kanban
    ports:
      - "3005:3000"
    volumes:
      - ./data:/app/data
    env_file:
      - .env
    restart: unless-stopped
COMPOSE_EOF
```

## 4. 配置环境变量

```bash
cd /opt/pomodoro-kanban

# 生成随机 JWT 密钥
echo "JWT_SECRET=$(openssl rand -hex 64)" > .env
```

编辑 `.env`，确认内容：

```bash
cat .env
# JWT_SECRET=<64字节随机十六进制字符串>
```

> **JWT 密钥说明**：密钥变更会导致所有已登录用户 token 失效。此密钥仅用于签发和验证 JWT，不会暴露到前端。

## 5. Docker 部署

### 5.1 方式一：通过 1Panel 面板部署（推荐）

1. 1Panel → **「容器」** → **「编排」**
2. 点击 **「创建编排」** 按钮
3. 填写：

| 配置项 | 值 |
|--------|-----|
| **名称** | `kanban` |
| **路径** | `/opt/pomodoro-kanban` |

4. 在编辑器中粘贴 `docker-compose.yml` 内容（3.3 节）
5. 点击 **「保存」**
6. 在编排列表中找到 `kanban`，点击 **「启动」**（▶ 按钮）

> 1Panel 编排功能会自动读取路径下的 `.env` 文件。首次启动需要编译 better-sqlite3 原生模块，可能需要 1-2 分钟。

### 5.2 方式二：命令行

```bash
cd /opt/pomodoro-kanban
docker compose up -d --build
```

### 5.3 验证

```bash
# 健康检查
curl http://127.0.0.1:3005/api/health
# 预期: {"status":"ok"}

# 首页（静态文件）
curl http://127.0.0.1:3005/
# 预期: HTML 内容

# 注册用户
curl -X POST http://127.0.0.1:3005/api/auth/register \
  -H "Content-Type: application/json" \
  -d '{"username":"test","password":"123456"}'
# 预期: {"token":"...","user":{"id":"...","username":"test"}}
```

查看日志：

```bash
docker compose logs -f
# 或
docker logs pomodoro-kanban -f --tail 50
```

## 6. OpenResty 反向代理配置

> 以下操作基于 1Panel v2 版本。

本应用通过子域名 `https://kanban.zelab.top/` 访问。子域名模式下，每个应用有独立的 `server {}` 块，无需处理路由优先级和前缀剥离问题。

---

### 方法一：通过面板 UI 创建（推荐）

#### 步骤 1：创建子域名网站

1. 1Panel → **「网站」**
2. 点击 **「创建网站」** 按钮
3. 选择 **「反向代理」** 标签
4. 填写：

| 配置项 | 值 |
|--------|-----|
| 主域名 | `kanban.zelab.top` |
| 代理地址 | `127.0.0.1:3005` |
| 启用 HTTPS | 先不勾选（稍后申请证书） |

5. 点击 **「确认」**

---

### 方法二：直接编辑配置文件（更灵活）

1. 1Panel → **「网站」** → 点击 `kanban.zelab.top` → **「配置」** → **「配置文件」**
2. 确认 `server {}` 块中反向代理配置为：

```nginx
location / {
    proxy_pass http://127.0.0.1:3005/;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_http_version 1.1;
}

# SSE 端点需要长连接支持
location /api/sse/events {
    proxy_pass http://127.0.0.1:3005;
    proxy_http_version 1.1;
    proxy_set_header Connection '';
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 86400s;
}
```

> **关键**：`/api/sse/events` 必须在 `/` **之前**，确保 SSE 优先匹配。SSE 需要关闭代理缓冲（`proxy_buffering off`）和长超时。

3. 点击 **「保存」**。

### 验证

```bash
curl -H "Host: kanban.zelab.top" http://127.0.0.1/
# 预期: HTML 首页内容
```

或在浏览器访问 `http://kanban.zelab.top/`。

## 7. SSL 证书（HTTPS）

### 申请证书

1. 1Panel → **「网站」** → 点击 `kanban.zelab.top` → **「配置」** → **「HTTPS」**
2. 点击 **「申请证书」**：

| 配置项 | 值 |
|--------|-----|
| 证书类型 | Let's Encrypt |
| 验证方式 | HTTP 验证 |
| 域名 | 勾选 `kanban.zelab.top` |
| 自动续签 | **开启** |

3. 点击 **「申请」**

### 启用 HTTPS

1. 证书申请成功后，在 **「HTTPS」** 标签页点击 **「启用 HTTPS」**
2. **「HTTP 选项」** 选择 **「禁止 HTTP」**（强制跳转 HTTPS）
3. 建议开启 **「HSTS」** 和 **「HTTP/2」**
4. 点击 **「保存」**

> 如果服务器已有泛域名证书（`*.zelab.top`），可直接使用，无需单独申请。

## 8. 数据库备份

SQLite 数据文件通过 Docker Volume 持久化在 `/opt/pomodoro-kanban/data/`。

### 定时备份（1Panel 计划任务）

1. 1Panel → **「计划任务」** → **「创建计划任务」**

| 配置项 | 值 |
|--------|-----|
| 任务名称 | 备份番茄看板数据库 |
| 执行周期 | 每天 3:00 |

脚本内容：

```bash
#!/bin/bash
BACKUP_DIR="/opt/backups/pomodoro-kanban"
mkdir -p "$BACKUP_DIR"
TIMESTAMP=$(date +%Y%m%d-%H%M%S)

cp /opt/pomodoro-kanban/data/kanban.db "$BACKUP_DIR/kanban-$TIMESTAMP.db"

# 保留最近 7 天
find "$BACKUP_DIR" -name "kanban-*.db" -mtime +7 -delete

echo "备份完成: kanban-$TIMESTAMP.db"
```

### 恢复

```bash
cd /opt/pomodoro-kanban
docker compose stop
cp /path/to/backup/kanban-XXXX.db data/kanban.db
docker compose start
```

## 9. 更新部署

```bash
cd /opt/pomodoro-kanban

# 上传新代码后重新构建
docker compose down && docker compose up -d --build
```

通过 1Panel 编排面板操作：编排列表 → `kanban` → **「重新构建」**。

## 10. 验证清单

部署完成后验证：

- [ ] DNS 解析生效：`nslookup kanban.zelab.top` 返回服务器 IP
- [ ] `https://kanban.zelab.top/` 正常显示番茄看板首页
- [ ] 未登录状态下任务管理正常（localStorage 模式）
- [ ] 点击登录按钮 → 登录模态框弹出
- [ ] 注册新用户 → 登录成功 → 用户名显示在顶栏
- [ ] 创建/编辑/拖拽任务正常
- [ ] 番茄钟功能正常
- [ ] 打开两个浏览器标签页 → 一个修改看板，另一个自动更新（SSE）
- [ ] 登出后恢复 localStorage 模式
- [ ] HTTPS 证书生效，浏览器显示安全锁

## 11. 故障排查

### 容器无法启动

```bash
docker compose logs kanban
```

常见原因：
- better-sqlite3 编译失败（检查 Dockerfile 中 `python3 make g++` 是否安装）
- 端口 3005 被占用：`ss -tlnp | grep 3005`
- 环境变量未设置

### DNS 解析不生效

```bash
nslookup kanban.zelab.top
```

如果返回 `NXDOMAIN`，检查 DNS 管理后台的 A 记录是否正确添加。

### 502 Bad Gateway

- 检查容器是否运行：`docker compose ps`
- 检查 OpenResty 配置中 `proxy_pass` 地址为 `127.0.0.1:3005`
- 检查 `/api/sse/events` location 块在 `/` location 块之前

### SSE 实时同步不工作

- 确认 Nginx 配置中 `/api/sse/events` 设置了 `proxy_buffering off`
- 确认容器日志中 SSE 连接正常：`docker logs pomodoro-kanban -f`

### 登录后数据不显示

- 确认 `.env` 中 `JWT_SECRET` 已设置
- 检查浏览器 Console 是否有 API 请求错误

## 附录：项目文件结构

```
/opt/pomodoro-kanban/
├── Dockerfile
├── docker-compose.yml
├── .dockerignore
├── .env                  # JWT_SECRET
├── index.html            # 前端单文件应用
├── logo.png
├── server/
│   ├── package.json
│   ├── package-lock.json
│   ├── server.js         # Express 入口
│   ├── auth.js           # JWT 签发/验证中间件
│   ├── db.js             # SQLite 初始化与连接
│   ├── sse.js            # SSE 连接管理与事件广播
│   └── routes/
│       ├── auth.js       # POST /api/auth/register, /login, GET /me
│       └── tasks.js      # GET/POST/PUT/DELETE /api/tasks
└── data/
    └── kanban.db         # SQLite 数据库（Docker Volume）
```
