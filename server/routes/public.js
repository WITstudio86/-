const { Router } = require('express');
const crypto = require('crypto');
const db = require('../db');

const router = Router();

/** 解析 X-Visitor-Name header（前端用 encodeURIComponent 编码） */
function getVisitorName(req) {
  const raw = req.headers['x-visitor-name'];
  if (!raw) return null;
  try {
    return decodeURIComponent(raw).trim();
  } catch (_e) {
    return raw.trim();
  }
}

/** 从数据库行转换为前端任务对象 */
function rowToTask(row) {
  let subtasks = [];
  if (row.subtasks) {
    try { subtasks = JSON.parse(row.subtasks); } catch (_e) { subtasks = []; }
  }
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    color: row.color,
    column: row.column_name,
    quadrant: row.quadrant || null,
    order: row.sort_order,
    createdAt: row.created_at,
    completedAt: row.completed_at || null,
    subtasks,
    visitorName: row.visitor_name || ''
  };
}

/** 验证 shareToken 并返回看板 */
function resolveBoard(shareToken) {
  return db.prepare("SELECT * FROM boards WHERE share_token = ? AND type = 'open'").get(shareToken);
}

/** 广播函数，由 server.js 注入 */
let broadcast = null;
function setBroadcast(fn) { broadcast = fn; }

// GET /api/public/board/:shareToken — 获取看板信息和所有任务
router.get('/board/:shareToken', (req, res) => {
  const board = resolveBoard(req.params.shareToken);
  if (!board) return res.status(404).json({ error: '看板不存在' });
  if (!board.is_active) return res.status(403).json({ error: '看板已关闭' });

  const tasks = db.prepare('SELECT * FROM tasks WHERE board_id = ? ORDER BY sort_order').all(board.id);
  res.json({
    board: { id: board.id, name: board.name, type: board.type },
    tasks: tasks.map(rowToTask)
  });
});

// POST /api/public/board/:shareToken/tasks — 创建任务（需要 X-Visitor-Name header）
router.post('/board/:shareToken/tasks', (req, res) => {
  const board = resolveBoard(req.params.shareToken);
  if (!board) return res.status(404).json({ error: '看板不存在' });
  if (!board.is_active) return res.status(403).json({ error: '看板已关闭' });

  const visitorName = getVisitorName(req);
  if (!visitorName || !visitorName.trim()) {
    return res.status(400).json({ error: '请先设置你的名字' });
  }

  const { title, description, color, column, quadrant, order, createdAt, subtasks } = req.body || {};
  if (!title) return res.status(400).json({ error: '任务标题不能为空' });

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const col = column || 'todo';
  const completedAt = col === 'completed' ? now : null;
  const subtasksJson = JSON.stringify(Array.isArray(subtasks) ? subtasks : []);

  db.prepare(`
    INSERT INTO tasks (id, user_id, title, description, color, column_name, quadrant, sort_order, created_at, completed_at, subtasks, board_id, visitor_name)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, board.user_id, title, description || '', color || '#9CA3AF', col,
         quadrant || 'q4', typeof order === 'number' ? order : 0, createdAt || now, completedAt, subtasksJson, board.id, visitorName.trim());

  const task = rowToTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(id));

  if (broadcast) broadcast(board.id, { type: 'task-change', action: 'create', task });
  res.status(201).json({ task });
});

// PUT /api/public/board/:shareToken/tasks/:id — 编辑任务
router.put('/board/:shareToken/tasks/:id', (req, res) => {
  const board = resolveBoard(req.params.shareToken);
  if (!board) return res.status(404).json({ error: '看板不存在' });
  if (!board.is_active) return res.status(403).json({ error: '看板已关闭' });

  const visitorName = getVisitorName(req);
  if (!visitorName || !visitorName.trim()) {
    return res.status(400).json({ error: '请先设置你的名字' });
  }

  const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND board_id = ?').get(req.params.id, board.id);
  if (!task) return res.status(404).json({ error: '任务不存在' });

  const { title, description, color, quadrant, subtasks } = req.body || {};
  db.prepare('UPDATE tasks SET title = ?, description = ?, color = ?, quadrant = ?, subtasks = ? WHERE id = ?')
    .run(
      title !== undefined ? title : task.title,
      description !== undefined ? description : task.description,
      color !== undefined ? color : task.color,
      quadrant !== undefined ? quadrant : task.quadrant,
      subtasks !== undefined ? JSON.stringify(subtasks) : task.subtasks,
      req.params.id
    );

  const updated = rowToTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(req.params.id));
  if (broadcast) broadcast(board.id, { type: 'task-change', action: 'update', task: updated });
  res.json({ task: updated });
});

/**
 * 将任务移动到目标列的指定位置，并重排同列 sort_order
 */
function reorderTasksOnMove(task, newCol, targetIndex, completedAt) {
  const sourceCol = task.column_name;
  const updateMoved = db.prepare(
    'UPDATE tasks SET column_name = ?, sort_order = ?, completed_at = ? WHERE id = ?'
  );
  const updateOrder = db.prepare('UPDATE tasks SET sort_order = ? WHERE id = ?');

  const targetSiblings = db.prepare(
    'SELECT id FROM tasks WHERE board_id = ? AND column_name = ? AND id != ? ORDER BY sort_order, created_at'
  ).all(task.board_id, newCol, task.id);

  let insertAt = typeof targetIndex === 'number' ? targetIndex : targetSiblings.length;
  if (insertAt < 0) insertAt = 0;
  if (insertAt > targetSiblings.length) insertAt = targetSiblings.length;

  const orderedTargetIds = targetSiblings.map(r => r.id);
  orderedTargetIds.splice(insertAt, 0, task.id);

  const moveTx = db.transaction(() => {
    orderedTargetIds.forEach((id, i) => {
      if (id === task.id) {
        updateMoved.run(newCol, i, completedAt, id);
      } else {
        updateOrder.run(i, id);
      }
    });

    if (sourceCol !== newCol) {
      const sourceSiblings = db.prepare(
        'SELECT id FROM tasks WHERE board_id = ? AND column_name = ? ORDER BY sort_order, created_at'
      ).all(task.board_id, sourceCol);
      sourceSiblings.forEach((row, i) => {
        updateOrder.run(i, row.id);
      });
    }
  });
  moveTx();
}

// PUT /api/public/board/:shareToken/tasks/:id/move — 移动任务
router.put('/board/:shareToken/tasks/:id/move', (req, res) => {
  const board = resolveBoard(req.params.shareToken);
  if (!board) return res.status(404).json({ error: '看板不存在' });
  if (!board.is_active) return res.status(403).json({ error: '看板已关闭' });

  const visitorName = getVisitorName(req);
  if (!visitorName || !visitorName.trim()) {
    return res.status(400).json({ error: '请先设置你的名字' });
  }

  const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND board_id = ?').get(req.params.id, board.id);
  if (!task) return res.status(404).json({ error: '任务不存在' });

  const { column, order: sort_order } = req.body || {};
  const newCol = column || task.column_name;
  const now = new Date().toISOString();

  let completedAt = task.completed_at;
  if (newCol === 'completed' && task.column_name !== 'completed') {
    completedAt = now;
  } else if (newCol !== 'completed') {
    completedAt = null;
  }

  reorderTasksOnMove(task, newCol, typeof sort_order === 'number' ? sort_order : undefined, completedAt);

  const updated = rowToTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(req.params.id));
  if (broadcast) broadcast(board.id, { type: 'task-change', action: 'move', task: updated });
  res.json({ task: updated });
});

module.exports = { router, setBroadcast };
