const { performance } = require('perf_hooks');
const { ActivationManager } = require('./activation');

// Hardware probing and encrypted state reads are expensive. Revalidate saved
// state at least every five seconds, but enforce the expiry on EVERY request.
const CACHE_MS = 5000;
let cached;

function clearActivationCache() {
  cached = null;
}

function getActivationAccess() {
  try {
    const now = Date.now();
    const tick = performance.now();
    if (!cached || tick - cached.tick >= CACHE_MS || now < cached.wallTime) {
      const info = ActivationManager.getActivationInfo();
      cached = { info, tick, wallTime: now };
    }
    const { info } = cached;
    const allowed = info.isActivated === true || (
      info.isTrialActive === true && !info.clockRolledBack &&
      Number.isFinite(info.trialExpirationDate) && info.trialExpirationDate > Date.now()
    );
    return { allowed, error: allowed ? null : 'activation_required' };
  } catch {
    clearActivationCache();
    return { allowed: false, error: 'activation_unavailable' };
  }
}

function requireActivation(_req, res, next) {
  const access = getActivationAccess();
  if (access.allowed) return next();
  res.setHeader('Cache-Control', 'no-store');
  return res.status(access.error === 'activation_unavailable' ? 503 : 403).json({ error: access.error });
}

module.exports = { getActivationAccess, requireActivation, clearActivationCache };
