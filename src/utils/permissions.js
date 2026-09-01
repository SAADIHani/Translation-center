export function canAccessSettings(role) {
  return ['admin', 'reception', 'translator', 'senior'].includes(role);
}

export function canManageClients(role) {
  return ['admin', 'reception', 'senior'].includes(role);
}

export function canAccessReports(role) {
  return ['admin', 'senior'].includes(role);
}

export function canCreateTasks(role) {
  return ['admin', 'reception', 'senior'].includes(role);
}

export function canAccessCaisse(role) {
  return ['admin', 'reception', 'senior'].includes(role);
}

export function canUseValidationQueue(role) {
  return ['admin', 'reception', 'senior'].includes(role);
}
