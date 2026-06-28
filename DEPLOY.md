# 番茄看板 部署指南

## 项目说明

番茄看板是一个集番茄钟计时器 + 看板任务管理 + 艾森豪威尔四象限于一体的效率工具。Node.js + Express 后端，better-sqlite3 数据库，JWT 认证，支持 SSE 多页面实时同步，前端为单文件 HTML（Vanilla JS）。

此应用通过子域名 `https://kanban.zelab.top/` 访问。

## 1. 准备工作

### 1.1 服务器要求

已安装 1Panel + OpenResty（详见根目录 `DEPLOY.md`）。

### 1.2 DNS 配置

在域名 DNS 管理后台添加一条 A 记录：

| 主机记录 | 记录类型 | 记录值 |
|---------|---------|--------|
| `kanban` | A | `<服务器公网IP>` |

> 如果使用 CDN（如 Cloudflare），SSL 证书申请期间需关闭橙色云朵（仅 DNS 模式）。

### 1.3 端口规划

| 环境 | 内部端口 | 宿主机端口 |
|------|---------|-----------|
| 容器内 | 3000 | 3005 |

> 不与现有端口（3000-3004）冲突，详见根目录 `DEPLOY.md`。

## 2. 上传项目文件

```bash
mkdir -p /opt/pomodoro-kanban
```

在本地项目根目录执行：

```bash
scp -r \
  index.html \
  logo.png \
  server/ \
  root@<服务器IP>:/opt/pomodoro-kanban/
```

> 不需要上传 `data/`、`node_modules/`、`docs/`、`.superpowers/` 目录。

上传后在**服务器上**创建根级 `package.json`（1Panel 运行环境需要在项目根目录找到 `package.json`）：

```bash
cat > /opt/pomodoro-kanban/package.json << 'EOF'
{
  "name": "pomodoro-kanban",
  "private": true,
  "scripts": {
    "start": "node server/server.js",
    "postinstall": "cd server && npm install"
  },
  "engines": {
    "node": ">=18"
  }
}
EOF
```

> **为什么需要这个文件**：应用源码中 `package.json` 在 `server/` 子目录，但 1Panel 运行环境会在项目根目录（`/opt/pomodoro-kanban`）执行 `npm install`。创建根级 `package.json` 后，`postinstall` 钩子会自动进入 `server/` 安装实际依赖。

## 3. 1Panel 创建 Node.js 运行环境

1Panel → **「网站」** → **「运行环境」** 标签 → 点击 **「创建运行环境」**：

### 基础配置

| 表单字段 | 值 |
|---------|-----|
| **名称** | `kanban` |
| **应用** | `Node.js` |
| **版本** | `22` |
| **源码目录** | `/opt/pomodoro-kanban` |

### 启动配置

| 表单字段 | 值 | 说明 |
|---------|-----|------|
| **启动命令** | 下拉选择 `start` | 自动读取 `package.json` 的 `scripts.start` |
| **安装命令** | 留空 | `postinstall` 钩子会自动处理依赖安装 |

### 端口配置

| 表单字段 | 值 |
|---------|-----|
| **应用端口** | `3000` |
| **外部映射端口** | `3005` |

### 其他配置

| 表单字段 | 值 |
|---------|-----|
| **包管理器** | `npm` |

点击 **「确认」**，1Panel 自动拉取 Node.js 镜像、安装依赖、PM2 启动。

> better-sqlite3 是 C++ 原生模块，首次 `npm install` 会在容器内编译。1Panel 的 Node.js 镜像已包含编译工具链（python3 + make + g++），无需额外配置。

## 4. 配置环境变量

1Panel → **「网站」** → **「运行环境」** → 点击 `kanban` → **「编辑」** → **「环境变量」**：

| 变量名 | 值 |
|--------|-----|
| `JWT_SECRET` | `openssl rand -hex 64` 生成的值 |

点击 **「保存」** → **「重启」** 使环境变量生效。

> **JWT 密钥说明**：密钥变更会导致所有已登录用户 token 失效。

## 5. 验证

```bash
# 健康检查
curl http://127.0.0.1:3005/api/health
# 预期: {"status":"ok"}

# 首页
curl http://127.0.0.1:3005/
# 预期: HTML 内容

# 注册测试
curl -X POST http://127.0.0.1:3005/api/auth/register \
  -H "Content-Type: application/json" \
  -d '{"username":"test","password":"123456"}'
# 预期: {"token":"...","user":{"id":"...","username":"test"}}
```

查看日志：1Panel → 运行环境 → `kanban` → **「日志」** 标签。

## 6. OpenResty 反向代理配置

本应用通过子域名 `https://kanban.zelab.top/` 访问。

### 步骤 1：创建子域名网站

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

### 步骤 2：调整 Nginx 配置（SSE 支持）

1Panel → **「网站」** → 点击 `kanban.zelab.top` → **「配置」** → **「配置文件」**，在 `location /` **之前**添加：

```nginx
# SSE 端点需要长连接和关闭缓冲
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

> **关键**：`/api/sse/events` 必须在 `/` **之前**，`proxy_buffering off` 是 SSE 工作的必要条件。

点击 **「保存」**。

### 验证

```bash
curl -H "Host: kanban.zelab.top" http://127.0.0.1/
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

SQLite 数据文件位于 `/opt/pomodoro-kanban/data/kanban.db`。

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
# 先停止运行环境（1Panel → 运行环境 → kanban → 停止）
cp /path/to/backup/kanban-XXXX.db /opt/pomodoro-kanban/data/kanban.db
# 再启动运行环境
```

## 9. 更新部署

```bash
# 上传新代码后
scp -r index.html server/ root@<IP>:/opt/pomodoro-kanban/

# 在 1Panel 中重启运行环境
```

1Panel → **「网站」** → **「运行环境」** → `kanban` → **「重启」**。

> 重启时 1Panel 会自动重新执行安装命令（`cd server && npm install`），确保依赖同步。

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

### 运行环境启动失败

1Panel → 运行环境 → `kanban` → **「日志」** 查看错误。

常见原因：
- `npm install` 失败（better-sqlite3 编译问题）→ 检查日志中是否有 `node-gyp` 错误。1Panel Node.js 镜像已内置编译工具，如仍失败，尝试在服务器手动执行 `cd /opt/pomodoro-kanban/server && npm install`
- 端口 3005 被占用：`ss -tlnp | grep 3005`
- 环境变量 `JWT_SECRET` 未设置

### DNS 解析不生效

```bash
nslookup kanban.zelab.top
```

如果返回 `NXDOMAIN`，检查 DNS 管理后台的 A 记录是否正确添加。

### 502 Bad Gateway

- 检查运行环境状态是否为"运行中"
- 检查反向代理地址为 `127.0.0.1:3005`
- 检查 `/api/sse/events` location 块在 `/` location 块之前

### SSE 实时同步不工作

- 确认 Nginx 中 `/api/sse/events` 设置了 `proxy_buffering off`
- 确认 `proxy_read_timeout` 设置了较长时间（86400s）
- 检查浏览器 Network 面板中 EventSource 连接状态

### 登录后数据不显示

- 确认 `JWT_SECRET` 环境变量已设置且与注册时一致
- 检查浏览器 Console 是否有 API 请求错误

## 附录：项目文件结构

```
/opt/pomodoro-kanban/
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
    └── kanban.db         # SQLite 数据库（自动创建）
```
