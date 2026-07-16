const { Router } = require('express');
const crypto = require('crypto');
const db = require('../db');
const { authMiddleware } = require('../auth');

const router = Router();
router.use(authMiddleware);

/** 将数据库行转换为前端任务对象 */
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

/** 获取用户的私有看板 ID（如果不存在则自动创建） */
function getPrivateBoardId(userId) {
  let board = db.prepare("SELECT id FROM boards WHERE user_id = ? AND type = 'private'").get(userId);
  if (!board) {
    const id = crypto.randomUUID();
    db.prepare("INSERT INTO boards (id, user_id, name, type, is_active, created_at) VALUES (?, ?, '我的看板', 'private', 1, ?)")
      .run(id, userId, new Date().toISOString());
    return id;
  }
  return board.id;
}

/** 广播函数，由 server.js 通过 setBroadcast() 注入 */
let broadcast = null;
function setBroadcast(fn) { broadcast = fn; }

// GET /api/tasks — 获取当前用户指定看板的任务（默认私有看板）
router.get('/', (req, res) => {
  const boardId = req.query.board_id || getPrivateBoardId(req.userId);

  // 验证看板属于该用户
  const board = db.prepare('SELECT * FROM boards WHERE id = ? AND user_id = ?').get(boardId, req.userId);
  if (!board) return res.status(404).json({ error: '看板不存在' });

  const rows = db.prepare('SELECT * FROM tasks WHERE board_id = ? ORDER BY sort_order').all(boardId);
  res.json({ tasks: rows.map(rowToTask) });
});

// POST /api/tasks — 创建任务
router.post('/', (req, res) => {
  const { title, description, color, column, quadrant, order, createdAt, subtasks, board_id } = req.body || {};
  if (!title) return res.status(400).json({ error: '任务标题不能为空' });

  const boardId = board_id || getPrivateBoardId(req.userId);

  // 验证看板属于该用户
  const board = db.prepare('SELECT * FROM boards WHERE id = ? AND user_id = ?').get(boardId, req.userId);
  if (!board) return res.status(400).json({ error: '看板不存在' });

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const col = column || 'todo';
  const completedAt = col === 'completed' ? now : null;
  const subtasksJson = JSON.stringify(Array.isArray(subtasks) ? subtasks : []);

  db.prepare(`
    INSERT INTO tasks (id, user_id, title, description, color, column_name, quadrant, sort_order, created_at, completed_at, subtasks, board_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, req.userId, title, description || '', color || '#9CA3AF', col,
         quadrant || 'q4', typeof order === 'number' ? order : 0, createdAt || now, completedAt, subtasksJson, boardId);

  const task = rowToTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(id));

  if (broadcast) broadcast(boardId, { type: 'task-change', action: 'create', task });
  res.status(201).json({ task });
});

// PUT /api/tasks/:id — 更新任务
router.put('/:id', (req, res) => {
  const boardId = req.body.board_id || getPrivateBoardId(req.userId);

  // 验证看板属于该用户
  const board = db.prepare('SELECT * FROM boards WHERE id = ? AND user_id = ?').get(boardId, req.userId);
  if (!board) return res.status(400).json({ error: '看板不存在' });

  const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND board_id = ?').get(req.params.id, boardId);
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
  if (broadcast) broadcast(boardId, { type: 'task-change', action: 'update', task: updated });
  res.json({ task: updated });
});

/**
 * 将任务移动到目标列的指定位置，并重排同列 sort_order
 * @param {object} task  数据库行
 * @param {string} newCol
 * @param {number|undefined} targetIndex
 * @param {string|null} completedAt
 */
function reorderTasksOnMove(task, newCol, targetIndex, completedAt) {
  const sourceCol = task.column_name;
  const updateMoved = db.prepare(
    'UPDATE tasks SET column_name = ?, sort_order = ?, completed_at = ? WHERE id = ?'
  );
  const updateOrder = db.prepare('UPDATE tasks SET sort_order = ? WHERE id = ?');

  // 目标列：排除当前任务后按 sort_order 排序，再插入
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

    // 跨列移动时重排源列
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

// PUT /api/tasks/:id/move — 移动任务到指定列
router.put('/:id/move', (req, res) => {
  const boardId = req.body.board_id || getPrivateBoardId(req.userId);

  // 验证看板属于该用户
  const board = db.prepare('SELECT * FROM boards WHERE id = ? AND user_id = ?').get(boardId, req.userId);
  if (!board) return res.status(400).json({ error: '看板不存在' });

  const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND board_id = ?').get(req.params.id, boardId);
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
  if (broadcast) broadcast(boardId, { type: 'task-change', action: 'move', task: updated });
  res.json({ task: updated });
});

// DELETE /api/tasks/:id — 删除任务
router.delete('/:id', (req, res) => {
  // 从 query 或 body 获取 board_id
  const boardId = req.query.board_id || (req.body && req.body.board_id) || getPrivateBoardId(req.userId);

  // 验证看板属于该用户
  const board = db.prepare('SELECT * FROM boards WHERE id = ? AND user_id = ?').get(boardId, req.userId);
  if (!board) return res.status(400).json({ error: '看板不存在' });

  const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND board_id = ?').get(req.params.id, boardId);
  if (!task) return res.status(404).json({ error: '任务不存在' });

  db.prepare('DELETE FROM tasks WHERE id = ?').run(req.params.id);

  if (broadcast) broadcast(boardId, { type: 'task-change', action: 'delete', task: { id: req.params.id } });
  res.json({ success: true });
});

// POST /api/tasks/import — 批量导入（数据迁移用）
router.post('/import', (req, res) => {
  const { tasks, board_id } = req.body || {};
  if (!Array.isArray(tasks) || tasks.length === 0) {
    return res.status(400).json({ error: '任务列表不能为空' });
  }

  const boardId = board_id || getPrivateBoardId(req.userId);

  // 验证看板属于该用户
  const board = db.prepare('SELECT * FROM boards WHERE id = ? AND user_id = ?').get(boardId, req.userId);
  if (!board) return res.status(400).json({ error: '看板不存在' });

  const insert = db.prepare(`
    INSERT INTO tasks (id, user_id, title, description, color, column_name, quadrant, sort_order, created_at, completed_at, subtasks, board_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertMany = db.transaction((items) => {
    for (const t of items) {
      const subtasksJson = JSON.stringify(Array.isArray(t.subtasks) ? t.subtasks : []);
      insert.run(
        t.id || crypto.randomUUID(), req.userId,
        t.title || '未命名任务', t.description || '', t.color || '#9CA3AF',
        t.column || 'todo', t.quadrant || 'q4',
        typeof t.order === 'number' ? t.order : 0,
        t.createdAt || new Date().toISOString(),
        t.completedAt || (t.column === 'completed' ? new Date().toISOString() : null),
        subtasksJson,
        boardId
      );
    }
    return items.length;
  });

  const count = insertMany(tasks);
  res.json({ imported: count });
});

module.exports = { router, setBroadcast };
