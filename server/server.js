const express = require('express');
const path = require('path');
const app = express();

app.use(express.json());

// 静态文件服务 —— 只显式暴露 index.html 和 logo.png，避免泄漏 data/ 目录等敏感文件
// 静态文件路径解析：兼容本地开发（server/ 子目录）和 Docker（同级目录）
const fs = require('fs');
const staticPath = (f) => {
  const parent = path.join(__dirname, '..', f);
  return fs.existsSync(parent) ? parent : path.join(__dirname, f);
};

// 首页
app.get('/', (_req, res) => res.sendFile(staticPath('index.html')));

// 开放看板分享页面路由
app.get('/board/:shareToken', (_req, res) => res.sendFile(staticPath('index.html')));

app.get('/logo.png', (_req, res) => res.sendFile(staticPath('logo.png')));

// 健康检查
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok' });
});

const authRoutes = require('./routes/auth');
app.use('/api/auth', authRoutes);

// 看板管理路由（需认证）
const boardRoutes = require('./routes/boards');
app.use('/api/boards', boardRoutes);

// 任务路由（需认证）
const { router: taskRoutes, setBroadcast } = require('./routes/tasks');
const { sseHandler, publicSseHandler, broadcast } = require('./sse');
setBroadcast(broadcast);

app.use('/api/tasks', taskRoutes);
app.get('/api/sse/events', sseHandler);

// 公开路由（无需认证）
const { router: publicRoutes, setBroadcast: setPublicBroadcast } = require('./routes/public');
setPublicBroadcast(broadcast);
app.use('/api/public', publicRoutes);

// 公开 SSE 端点
app.get('/api/sse/public/:shareToken', publicSseHandler);

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`服务器已启动: http://localhost:${PORT}`);
});
