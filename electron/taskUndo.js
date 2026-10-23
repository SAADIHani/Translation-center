const { canAccessFinance, isFinancialTaskAction } = require('./financePermissions');
const RELATED_TABLES = ['payments', 'refunds', 'feedback', 'alerts', 'task_translation_pairs', 'task_work_records'];

function snapshotTask(db, taskId) {
  const task = db.prepare('SELECT * FROM tasks WHERE id=?').get(taskId);
  if (!task) return null;
  const state = { task };
  for (const table of [...RELATED_TABLES, 'task_files']) {
    state[table] = db.prepare(`SELECT * FROM ${table} WHERE task_id=? ORDER BY id`).all(taskId);
  }
  return state;
}

function comparable(state) {
  if (!state) return '';
  const copy = { ...state, task: { ...state.task } };
  // Reversing an action itself updates this timestamp, allowing consecutive undos.
  delete copy.task.updated_at;
  return JSON.stringify(copy);
}

function getUndoAction(db, taskId, user) {
  const row = db.prepare('SELECT * FROM task_undo WHERE task_id=? AND undone_at IS NULL ORDER BY id DESC LIMIT 1').get(taskId);
  if (!row || (user.role !== 'admin' && Number(row.actor_id) !== Number(user.id))) return null;
  if (!canAccessFinance(user.role) && isFinancialTaskAction(row.action)) return null;
  if (comparable(snapshotTask(db, taskId)) !== comparable(JSON.parse(row.after_json))) return null;
  return { id: row.id, action: row.action, created_at: row.created_at };
}

function captureUndo(db, req, res, next) {
  const match = req.path.match(/^\/(\d+)\/(confirm-payment|add-payment|assign|start|rework|submit|claim|approve|complete|return|cancel|payments\/\d+)$/);
  if (!match || !['PATCH', 'DELETE'].includes(req.method)) return next();
  const before = snapshotTask(db, Number(match[1]));
  if (!before) return next();
  // These workflow handlers do all database work synchronously. Commit the
  // action and its undo record together; failed responses restore prior state.
  db.exec('SAVEPOINT workflow_action');
  let active = true;
  const finish = (commit) => {
    if (!active) return;
    if (!commit) db.exec('ROLLBACK TO workflow_action');
    db.exec('RELEASE workflow_action');
    active = false;
  };
  res.once('close', () => finish(false));
  const sendJson = res.json.bind(res);
  res.json = (body) => {
    const succeeded = res.statusCode < 300 && body?.ok;
    try {
      if (active && succeeded) {
        const after = snapshotTask(db, before.task.id);
        db.prepare(`INSERT INTO task_undo (task_id, actor_id, action, before_json, after_json, created_at)
          VALUES (?,?,?,?,?,?)`).run(before.task.id, req.user.id, match[2], JSON.stringify(before), JSON.stringify(after), new Date().toISOString());
      }
      finish(succeeded);
    } catch (error) {
      finish(false);
      throw error;
    }
    return sendJson(body);
  };
  next();
}

function undoTaskAction(db, taskId, user, actionId) {
  return db.transaction(() => {
    const available = getUndoAction(db, taskId, user);
    if (!available || Number(available.id) !== Number(actionId)) {
      const error = new Error('This action can no longer be undone. Refresh the task; another action may have occurred.');
      error.status = 409;
      throw error;
    }
    const action = db.prepare('SELECT * FROM task_undo WHERE id=?').get(available.id);
    const before = JSON.parse(action.before_json);
    const current = snapshotTask(db, taskId);
    const now = new Date().toISOString();
    const columns = Object.keys(before.task).filter(key => key !== 'id' && key !== 'updated_at');
    db.prepare(`UPDATE tasks SET ${columns.map(key => `${key}=?`).join(',')}, updated_at=? WHERE id=?`)
      .run(...columns.map(key => before.task[key]), now, taskId);
    for (const table of RELATED_TABLES) {
      db.prepare(`DELETE FROM ${table} WHERE task_id=?`).run(taskId);
      for (const row of before[table]) {
        const keys = Object.keys(row);
        db.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`)
          .run(...keys.map(key => row[key]));
      }
    }
    db.prepare('UPDATE task_undo SET undone_at=? WHERE id=?').run(now, action.id);
    db.prepare(`INSERT INTO task_history (task_id, changed_by, old_status, new_status, note, changed_at)
      VALUES (?,?,?,?,?,?)`).run(taskId, user.id, current.task.status, before.task.status, `Undo: ${action.action}`, now);
    return before.task.status;
  })();
}

module.exports = { captureUndo, getUndoAction, undoTaskAction };
