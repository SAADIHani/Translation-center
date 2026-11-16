function canAccessFinance(role) {
  return ['admin', 'reception', 'senior'].includes(role);
}

const FINANCIAL_TASK_FIELDS = [
  'total_price', 'translation_fee', 'delivery_fee', 'advance_amount',
  'advance_confirmed', 'advance_confirmed_by', 'advance_confirmed_at',
  'payments_total', 'credited_paid', 'remaining_amount', 'payments', 'refunds',
];

function taskForRole(task, role) {
  if (canAccessFinance(role)) return task;
  const result = { ...task };
  for (const field of FINANCIAL_TASK_FIELDS) delete result[field];
  if (result.history) {
    result.history = result.history.map(entry => ({
      ...entry,
      // Payment history notes contain amounts even after prices are removed.
      note: /payment|refund/i.test(entry.note || '') ? null : entry.note,
    }));
  }
  return result;
}

function isFinancialTaskAction(action) {
  return /^(confirm-payment|add-payment|payments\/\d+|complete|cancel)$/.test(action);
}

module.exports = { canAccessFinance, taskForRole, isFinancialTaskAction };
