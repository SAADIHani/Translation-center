export function canAccessSettings(role) {
  return ['admin', 'reception', 'translator', 'senior'].includes(role);
}

export function canManageClients(role) {
  return ['admin', 'reception', 'senior'].includes(role);
}

export function canAccessReports(role) {
  return ['admin', 'senior', 'translator'].includes(role);
}

export function canCreateTasks(role) {
  return canAccessFinance(role);
}

export function canAccessFinance(role) {
  return ['admin', 'reception', 'senior'].includes(role);
}

export function canAccessCaisse(role) {
  return canAccessFinance(role);
}

export function canUseValidationQueue(role) {
  return ['admin', 'reception', 'senior'].includes(role);
}
