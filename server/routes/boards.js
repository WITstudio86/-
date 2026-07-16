const { Router } = require('express');
const crypto = require('crypto');
const db = require('../db');
const { authMiddleware } = require('../auth');

const router = Router();
router.use(authMiddleware);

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

// GET /api/boards — 获取当前用户所有看板（私有看板不存在则自动创建）
router.get('/', (req, res) => {
  // 确保私有看板存在
  getPrivateBoardId(req.userId);
  const boards = db.prepare('SELECT * FROM boards WHERE user_id = ? ORDER BY created_at').all(req.userId);
  res.json({ boards });
});

// POST /api/boards — 创建开放看板（每人只能有一个）
router.post('/', (req, res) => {
  const { name } = req.body || {};

  // 检查是否已有开放看板
  const existing = db.prepare("SELECT id FROM boards WHERE user_id = ? AND type = 'open'").get(req.userId);
  if (existing) {
    return res.status(400).json({ error: '你已经有一个开放看板了' });
  }

  const id = crypto.randomUUID();
  const shareToken = crypto.randomUUID().replace(/-/g, '').substring(0, 12);
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO boards (id, user_id, name, type, share_token, is_active, created_at)
    VALUES (?, ?, ?, 'open', ?, 1, ?)
  `).run(id, req.userId, name || '开放看板', shareToken, now);

  const board = db.prepare('SELECT * FROM boards WHERE id = ?').get(id);
  res.status(201).json({ board });
});

// PUT /api/boards/:id — 更新看板名称
router.put('/:id', (req, res) => {
  const board = db.prepare('SELECT * FROM boards WHERE id = ? AND user_id = ?').get(req.params.id, req.userId);
  if (!board) return res.status(404).json({ error: '看板不存在' });

  const { name } = req.body || {};
  if (name !== undefined) {
    db.prepare('UPDATE boards SET name = ? WHERE id = ?').run(name, req.params.id);
  }

  const updated = db.prepare('SELECT * FROM boards WHERE id = ?').get(req.params.id);
  res.json({ board: updated });
});

// POST /api/boards/:id/close — 关闭开放看板，选择性迁移任务
router.post('/:id/close', (req, res) => {
  const board = db.prepare("SELECT * FROM boards WHERE id = ? AND user_id = ? AND type = 'open'").get(req.params.id, req.userId);
  if (!board) return res.status(404).json({ error: '开放看板不存在' });
  if (!board.is_active) return res.status(400).json({ error: '看板已经关闭' });

  const { migrateTaskIds } = req.body || {};
  const privateBoardId = getPrivateBoardId(req.userId);

  if (Array.isArray(migrateTaskIds) && migrateTaskIds.length > 0) {
    // 将指定任务迁移到私有看板
    const updateStmt = db.prepare('UPDATE tasks SET board_id = ?, visitor_name = ? WHERE id = ? AND board_id = ?');
    const migrate = db.transaction((taskIds) => {
      for (const taskId of taskIds) {
        updateStmt.run(privateBoardId, '', taskId, board.id);
      }
      return taskIds.length;
    });
    const count = migrate(migrateTaskIds);
    console.log(`[boards] 从开放看板 ${board.id} 迁移了 ${count} 个任务到私有看板 ${privateBoardId}`);
  }

  // 将看板标记为关闭
  db.prepare('UPDATE boards SET is_active = 0 WHERE id = ?').run(board.id);

  res.json({ success: true, migrated: migrateTaskIds ? migrateTaskIds.length : 0 });
});

// DELETE /api/boards/:id — 删除开放看板
router.delete('/:id', (req, res) => {
  const board = db.prepare("SELECT * FROM boards WHERE id = ? AND user_id = ? AND type = 'open'").get(req.params.id, req.userId);
  if (!board) return res.status(404).json({ error: '开放看板不存在' });

  db.prepare('DELETE FROM boards WHERE id = ?').run(req.params.id);
  res.json({ success: true });
});

module.exports = router;
