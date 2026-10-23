// Use the same task owner, document count, and creation date as the task list.
// Work records supply timing only; stale submissions must not inflate totals.
function productivity(db, workType, from, to) {
  const seniorReport = workType === 'review';
  const period = [from || '2000-01-01', to || '2099-12-31'];
  const matchingTasks = `(t.assigned_to=u.id ${seniorReport ? 'OR t.validated_by=u.id' : ''})
    AND t.status IN ('in_review','validating','validated','completed')
    AND date(t.created_at, 'localtime') BETWEEN ? AND ?`;
  const rows = db.prepare(`
    SELECT u.id, u.name, u.role,
      COUNT(t.id) as total,
      COALESCE(SUM(t.document_count), 0) as documents,
      COUNT(CASE WHEN t.id IS NOT NULL AND t.document_count IS NULL THEN 1 END) as uncounted_tasks,
      COUNT(CASE WHEN t.status IN ('validated','completed') THEN 1 END) as validated,
      0 as returned,
      COALESCE(SUM(CASE WHEN t.assigned_to=u.id THEN t.document_count ELSE 0 END), 0) as own_documents,
      COALESCE(SUM(CASE WHEN t.assigned_to IS NOT u.id THEN t.document_count ELSE 0 END), 0) as reviewed_documents,
      AVG((julianday(w.done_at)-julianday(t.created_at))*24) as avg_hours
    FROM users u
    LEFT JOIN tasks t ON ${matchingTasks}
    LEFT JOIN task_work_records w ON w.task_id=t.id AND w.user_id=u.id
      AND w.work_type=CASE WHEN t.assigned_to=u.id THEN 'translation' ELSE 'review' END
    WHERE u.role IN (${seniorReport ? "'senior','admin'" : "'translator','senior','admin'"})
    GROUP BY u.id ORDER BY documents DESC, u.name COLLATE NOCASE
  `).all(...period);
  if (!seniorReport) return rows;

  const contributors = db.prepare(`
    SELECT u.id as senior_id, t.assigned_to as id, owner.name,
      t.assigned_to=u.id as is_own,
      COUNT(t.id) as total, COALESCE(SUM(t.document_count), 0) as documents,
      COUNT(CASE WHEN t.document_count IS NULL THEN 1 END) as uncounted_tasks
    FROM users u
    JOIN tasks t ON ${matchingTasks}
    LEFT JOIN users owner ON owner.id=t.assigned_to
    WHERE u.role IN ('senior','admin')
    GROUP BY u.id, t.assigned_to
    ORDER BY u.id, is_own DESC, owner.name COLLATE NOCASE, t.assigned_to
  `).all(...period);
  const bySenior = new Map(rows.map(row => [row.id, []]));
  for (const contributor of contributors) {
    const { senior_id, ...details } = contributor;
    bySenior.get(senior_id).push({ ...details, is_own: Boolean(details.is_own) });
  }
  return rows.map(row => {
    const breakdown = bySenior.get(row.id);
    if (!breakdown.some(contributor => contributor.is_own)) {
      breakdown.unshift({ id: row.id, name: row.name, is_own: true, total: 0, documents: 0, uncounted_tasks: 0 });
    }
    return { ...row, contributors: breakdown };
  });
}

module.exports = { productivity };
