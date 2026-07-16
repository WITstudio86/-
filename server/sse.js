const jwt = require('jsonwebtoken');
const { JWT_SECRET } = require('./auth');
const db = require('./db');

/** boardId → Set<response> */
const clients = new Map();

/** 标准 SSE 端点（需 JWT 认证），传 boardId 参数订阅特定看板 */
function sseHandler(req, res) {
  // 通过 query 参数传递 token（EventSource 不支持自定义头部）
  const token = req.query.token;
  if (!token) {
    res.status(401).json({ error: '未提供认证令牌' });
    return;
  }

  let userId;
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    userId = payload.userId;
  } catch (_err) {
    res.status(401).json({ error: '令牌无效或已过期' });
    return;
  }

  // boardId 可选：未传时订阅该用户所有看板，传了只订阅指定看板
  const boardId = req.query.boardId;

  // 设置 SSE 头部
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'Access-Control-Allow-Origin': '*'
  });

  // 发送初始连接确认
  res.write(`data: ${JSON.stringify({ type: 'connected' })}\n\n`);

  // 注册客户端：按 boardId 注册（如果指定），否则按 userId
  const clientKey = boardId || userId;
  if (!clients.has(clientKey)) clients.set(clientKey, new Set());
  clients.get(clientKey).add(res);

  // 如果是按 userId 注册，记录 userId → res 映射以便按 userId 广播
  res._userId = userId;
  res._boardId = boardId || null;

  // 客户端断开时清理
  req.on('close', () => {
    const keyClients = clients.get(clientKey);
    if (keyClients) {
      keyClients.delete(res);
      if (keyClients.size === 0) clients.delete(clientKey);
    }
  });
}

/** 公开 SSE 端点（通过 shareToken 认证），用于开放看板的实时更新 */
function publicSseHandler(req, res) {
  const { shareToken } = req.params;

  const board = db.prepare("SELECT * FROM boards WHERE share_token = ? AND type = 'open' AND is_active = 1").get(shareToken);
  if (!board) {
    res.status(404).json({ error: '看板不存在或已关闭' });
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'Access-Control-Allow-Origin': '*'
  });

  res.write(`data: ${JSON.stringify({ type: 'connected' })}\n\n`);

  const boardId = board.id;
  if (!clients.has(boardId)) clients.set(boardId, new Set());
  clients.get(boardId).add(res);

  req.on('close', () => {
    const boardClients = clients.get(boardId);
    if (boardClients) {
      boardClients.delete(res);
      if (boardClients.size === 0) clients.delete(boardId);
    }
  });
}

/** 向指定看板的所有 SSE 连接广播事件 */
function broadcast(boardId, event) {
  const boardClients = clients.get(boardId);
  if (boardClients) {
    const data = `data: ${JSON.stringify(event)}\n\n`;
    for (const res of boardClients) {
      try { res.write(data); } catch (_) { /* 连接已关闭 */ }
    }
  }
}

module.exports = { sseHandler, publicSseHandler, broadcast };
