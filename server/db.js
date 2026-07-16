const Database = require('better-sqlite3');
const path = require('path');

const DB_PATH = path.join(__dirname, '..', 'data', 'kanban.db');

// 确保 data 目录存在
const fs = require('fs');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new Database(DB_PATH);

// 启用 WAL 模式提升并发性能
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// 初始化表结构
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id            TEXT PRIMARY KEY,
    username      TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    created_at    TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS boards (
    id           TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name         TEXT NOT NULL,
    type         TEXT NOT NULL DEFAULT 'private',
    share_token  TEXT UNIQUE,
    is_active    INTEGER NOT NULL DEFAULT 1,
    created_at   TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS tasks (
    id           TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title        TEXT NOT NULL,
    description  TEXT DEFAULT '',
    color        TEXT NOT NULL,
    column_name  TEXT NOT NULL,
    quadrant     TEXT,
    sort_order   INTEGER NOT NULL,
    created_at   TEXT NOT NULL,
    completed_at TEXT,
    subtasks     TEXT DEFAULT '[]'
  );

  CREATE INDEX IF NOT EXISTS idx_tasks_user_id ON tasks(user_id);
  CREATE INDEX IF NOT EXISTS idx_tasks_user_column ON tasks(user_id, column_name);
  CREATE INDEX IF NOT EXISTS idx_boards_user_id ON boards(user_id);
`);

// 迁移：为已有的 tasks 表添加 subtasks 列（如果不存在）
try {
  db.prepare('SELECT subtasks FROM tasks LIMIT 1').all();
} catch (_e) {
  db.exec('ALTER TABLE tasks ADD COLUMN subtasks TEXT DEFAULT \'[]\'');
  console.log('[db] 已为 tasks 表添加 subtasks 列');
}

// 迁移：为 tasks 表添加 board_id 列（如果不存在）
try {
  db.prepare('SELECT board_id FROM tasks LIMIT 1').all();
} catch (_e) {
  db.exec('ALTER TABLE tasks ADD COLUMN board_id TEXT REFERENCES boards(id) ON DELETE CASCADE');
  console.log('[db] 已为 tasks 表添加 board_id 列');
}

// 迁移：为 tasks 表添加 visitor_name 列（如果不存在）
try {
  db.prepare('SELECT visitor_name FROM tasks LIMIT 1').all();
} catch (_e) {
  db.exec("ALTER TABLE tasks ADD COLUMN visitor_name TEXT DEFAULT ''");
  console.log('[db] 已为 tasks 表添加 visitor_name 列');
}

// 迁移：为已有用户创建私有看板并回填 board_id
const existingUsers = db.prepare('SELECT id FROM users').all();
const insertBoard = db.prepare("INSERT INTO boards (id, user_id, name, type, share_token, is_active, created_at) VALUES (?, ?, '我的看板', 'private', NULL, 1, ?)");
const updateTaskBoard = db.prepare('UPDATE tasks SET board_id = ? WHERE user_id = ? AND board_id IS NULL');
const crypto = require('crypto');

for (const user of existingUsers) {
  let board = db.prepare("SELECT id FROM boards WHERE user_id = ? AND type = 'private'").get(user.id);
  if (!board) {
    const boardId = crypto.randomUUID();
    insertBoard.run(boardId, user.id, new Date().toISOString());
    board = { id: boardId };
    console.log(`[db] 为用户 ${user.id} 创建私有看板`);
  }
  // 回填该用户没有 board_id 的任务
  const result = updateTaskBoard.run(board.id, user.id);
  if (result.changes > 0) {
    console.log(`[db] 已将 ${result.changes} 个任务关联到私有看板 ${board.id}`);
  }
}

// 确保 board_id 列的索引存在
try {
  db.exec('CREATE INDEX IF NOT EXISTS idx_tasks_board_id ON tasks(board_id)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_tasks_board_column ON tasks(board_id, column_name)');
} catch (_e) {
  // 索引可能已存在
}

module.exports = db;
