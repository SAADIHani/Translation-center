// Exercise real HTTP/socket enforcement with isolated data and temporary signing
// keys. The production private key is neither needed nor loaded by this test.
const path = require('path');
if (!process.versions.electron) {
  const result = require('child_process').spawnSync(process.execPath,
    [path.join(__dirname, 'run-electron.js'), __filename], {
      cwd: path.resolve(__dirname, '..'), stdio: 'inherit',
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    });
  process.exit(result.status ?? 1);
}

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const vm = require('node:vm');
const net = require('node:net');
const { io: connect } = require('socket.io-client');
const { transformSync } = require('esbuild');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tradexa-activation-'));
process.env.TRANSLATION_CENTER_DATA_DIR = temp;
process.env.TRANSLATION_CENTER_STORAGE_DIR = path.join(temp, 'storage');
process.env.TRANSLATION_CENTER_SERVICE_MODE = '1';
process.env.TRANSLATION_CENTER_BIND = '127.0.0.1';
delete process.env.TRANSLATION_CENTER_ACTIVATION_TEST_MODE;
const paths = require('../electron/paths');
paths.LEGACY_DATA_DIR = temp;
paths.LEGACY_DB_PATH = paths.DB_PATH;
paths.LEGACY_STORAGE_DIR = paths.STORAGE_DIR;
const DAY = 86400000;
const source = fs.readFileSync(path.join(__dirname, '../electron/activation.js'), 'utf8');
const pair = crypto.generateKeyPairSync('ed25519');
const fixtureSource = source.replace(/-----BEGIN PUBLIC KEY-----[\s\S]*?-----END PUBLIC KEY-----/,
  pair.publicKey.export({ type: 'spki', format: 'pem' }).trim());

function loadManager(code, clock = Date, suffix = '') {
  const sandbox = {
    require: name => name === './paths' ? { DATA_DIR: temp } : require(name),
    module: { exports: {} }, Buffer, Date: clock,
    process: { platform: process.platform, env: {} },
  };
  vm.runInNewContext(code, sandbox, { filename: 'activation-fixture.js' });
  const manager = sandbox.module.exports.ActivationManager;
  manager.generateMachineId = () => 'test-server';
  manager.getConfigPath = () => path.join(temp, `activation${suffix}`);
  manager.getShadowPath = () => path.join(temp, `shadow${suffix}`);
  return { manager, sandbox };
}

function checkManager() {
  let now = Date.now();
  const start = now;
  class Clock extends Date { static now() { return now; } }
  const { manager: A, sandbox } = loadManager(source, Clock, '-unit');
  const info = A.getActivationInfo();
  assert.equal(info.trialDurationDays, 30);
  assert.equal(info.trialExpirationDate, start + 30 * DAY);
  assert.equal(info.isTrialActive, true);
  now += 29.5 * DAY;
  assert.equal(A.getActivationInfo().remainingTrialDays, 1);
  now = start + 30 * DAY;
  assert.equal(A.getActivationInfo().isTrialActive, false);
  fs.unlinkSync(A.getConfigPath());
  assert.equal(A.getActivationInfo().firstUseAt, start);
  now -= 2 * 3600000;
  assert.equal(A.getActivationInfo().clockRolledBack, true);
  assert.equal(A.getActivationInfo().isTrialActive, false);
  now = start + 40 * DAY;
  sandbox.process.env.TRANSLATION_CENTER_ACTIVATION_TEST_MODE = 'active';
  assert.equal(A.getActivationInfo().isTrialActive, false, 'Active override cannot extend trial');
  assert.equal(A.setActivationKey('INVALID'), false);
  assert.equal(A.validateActivationKey('test-server', A.formatKey(crypto.randomBytes(64))), false);
  console.log('PASS 30-day trial, exact expiry, shadow persistence, rollback, invalid keys and override bypass');
}

// A small hook host exercises the gate's state transitions and event/timer
// lifecycle without adding a DOM dependency to the application.
function gateHost({ desktop = false, runtimeFails = false } = {}) {
  let clock = 0;
  let answer = { isActivated: false, isTrialActive: true, serverTime: 1000, trialExpirationDate: 2000 };
  let calls = 0;
  let cursor = 0;
  const hooks = [];
  const effects = [];
  const timers = new Map();
  let nextTimer = 1;
  const window = new EventTarget();
  if (desktop) window.electronAPI = { validateActivationKey: async () => true };
  const document = new EventTarget();
  document.hidden = false;
  const same = (a, b) => a && b && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  const React = {
    createElement: (type, props, ...children) => ({ type, props: { ...props, children } }),
    useState(initial) {
      const i = cursor++;
      if (!hooks[i]) hooks[i] = { value: initial };
      return [hooks[i].value, value => { hooks[i].value = typeof value === 'function' ? value(hooks[i].value) : value; }];
    },
    useRef(initial) {
      const i = cursor++;
      if (!hooks[i]) hooks[i] = { current: initial };
      return hooks[i];
    },
    useCallback(fn, deps) {
      const i = cursor++;
      if (!same(hooks[i]?.deps, deps)) hooks[i] = { fn, deps };
      return hooks[i].fn;
    },
    useEffect(fn, deps) {
      const i = cursor++;
      if (!same(hooks[i]?.deps, deps)) effects.push(() => {
        hooks[i]?.cleanup?.();
        hooks[i] = { deps, cleanup: fn() };
      });
    },
  };
  const compiled = transformSync(fs.readFileSync(path.join(__dirname, '../src/components/ActivationGate.jsx'), 'utf8'),
    { loader: 'jsx', format: 'cjs' }).code;
  const sandbox = {
    require(name) {
      if (name === 'react') return React;
      if (name === 'react-i18next') return { useTranslation: () => ({ t: key => key }) };
      if (name === '../i18n') return { language: 'en' };
      if (name === '../api') return { api: { getActivationStatus: async () => {
        calls++;
        if (answer instanceof Error) throw answer;
        return typeof answer === 'function' ? answer() : answer;
      } } };
      if (name === '../utils/serverConfig') return {
        loadRuntimeInfo: async () => runtimeFails ? null : { isPackaged: true },
        isClientInstallRuntime: () => !desktop,
      };
      throw Error(`Unexpected import: ${name}`);
    },
    module: { exports: {} }, window, document, AbortSignal,
    performance: { now: () => clock },
    setInterval: (fn, ms) => { const id = nextTimer++; timers.set(id, { fn, ms, repeat: true }); return id; },
    clearInterval: id => timers.delete(id),
    setTimeout: (fn, ms) => { const id = nextTimer++; timers.set(id, { fn, ms }); return id; },
    clearTimeout: id => timers.delete(id),
  };
  vm.runInNewContext(compiled, sandbox);
  const Component = sandbox.module.exports.default;
  let tree;
  function render() {
    cursor = 0;
    tree = Component({ children: 'workspace' });
    while (effects.length) effects.shift()();
    return tree;
  }
  return {
    window, document, timers,
    set answer(value) { answer = value; },
    get calls() { return calls; },
    get open() { return tree === 'workspace'; },
    get text() { return JSON.stringify(tree); },
    set clock(value) { clock = value; },
    render,
    async settle() { for (let i = 0; i < 8; i++) { await Promise.resolve(); render(); } },
    poll() { [...timers.values()].find(timer => timer.repeat).fn(); },
    unmount() { hooks.forEach(hook => hook?.cleanup?.()); },
  };
}

async function checkGate() {
  const host = gateHost(); // Browser with no Electron bridge must still verify.
  host.render();
  assert.equal(host.open, false);
  await host.settle();
  assert.equal(host.open, true);
  host.clock = 1000;
  const expiry = [...host.timers.values()].find(timer => !timer.repeat);
  assert.ok(expiry);
  host.answer = { isActivated: false, isTrialActive: false, serverTime: 2000, trialExpirationDate: 2000 };
  expiry.fn();
  host.render();
  assert.equal(host.open, false, 'Known deadline immediately hides workspace');
  await host.settle();
  host.answer = new Error('Server unreachable');
  host.poll();
  await host.settle();
  assert.equal(host.open, false);
  assert.ok(host.text.includes('activationCheckUnavailable'));
  host.answer = { isActivated: true, isTrialActive: false };
  host.window.dispatchEvent(new Event('focus'));
  await host.settle();
  assert.equal(host.open, true, 'Activation on server unlocks an existing client');
  host.answer = {};
  host.poll();
  await host.settle();
  assert.equal(host.open, false, 'Malformed status cannot unlock the app');
  host.unmount();
  assert.equal(host.timers.size, 0);

  const failing = gateHost({ desktop: true, runtimeFails: true });
  failing.render();
  await failing.settle();
  assert.equal(failing.open, false, 'Runtime IPC failures must block access');
  failing.unmount();

  const stale = gateHost();
  let resolveOld;
  stale.answer = () => new Promise(resolve => { resolveOld = resolve; });
  stale.render();
  await stale.settle();
  stale.answer = new Error('Unavailable');
  stale.window.dispatchEvent(new Event('activation:required'));
  await stale.settle();
  resolveOld({ isActivated: true, isTrialActive: false });
  await stale.settle();
  assert.equal(stale.open, false, 'An older success cannot override a newer failure');
  stale.unmount();
  console.log('PASS UI expiry, browser enforcement, failed/malformed checks, recovery, stale responses and cleanup');
}

async function checkApi() {
  const window = new EventTarget();
  const events = [];
  window.addEventListener('activation:required', event => events.push(event.detail.error));
  class CustomEvent extends Event {
    constructor(type, options) { super(type); this.detail = options.detail; }
  }
  let error = 'activation_required';
  let status = 403;
  let lastOptions;
  const compiled = transformSync(fs.readFileSync(path.join(__dirname, '../src/api.js'), 'utf8'), { format: 'cjs' }).code;
  const sandbox = {
    require(name) {
      if (name === './utils/serverConfig') return { getApiBaseUrl: () => 'http://test/api', getInstallSecret: () => '' };
      if (name === './utils/debugLog') return { debugLog() {} };
      throw Error(`Unexpected import: ${name}`);
    },
    module: { exports: {} }, window, CustomEvent, URLSearchParams, FormData,
    localStorage: { getItem: () => null },
    fetch: async (_url, options) => {
      lastOptions = options;
      return new Response(JSON.stringify({ error }), { status, headers: { 'Content-Type': 'application/json' } });
    },
  };
  vm.runInNewContext(compiled, sandbox);
  const { api, apiFetch } = sandbox.module.exports;
  await assert.rejects(api.getTasks(), failure => failure.code === 'activation_required');
  assert.deepEqual(events, ['activation_required']);
  status = 503;
  error = 'activation_unavailable';
  const signal = AbortSignal.timeout(10000);
  await assert.rejects(api.getActivationStatus({ signal }));
  assert.equal(lastOptions.signal, signal);
  assert.equal(events.length, 1, 'Status-check failures cannot recursively trigger more checks');
  const response = await apiFetch('/admin/backup');
  assert.deepEqual(await response.json(), { error: 'activation_unavailable' });
  assert.deepEqual(events, ['activation_required', 'activation_unavailable']);
  status = 403;
  error = 'Forbidden';
  await assert.rejects(api.getTasks());
  assert.equal(events.length, 2, 'Normal permission errors do not trigger activation');
  console.log('PASS API rejection events, check timeouts, download response preservation and no retry loops');
}

let server;
const sockets = [];
async function main() {
  checkManager();
  await checkGate();
  await checkApi();
  const { manager: A, sandbox } = loadManager(fixtureSource);
  require('../electron/activation').ActivationManager = A;
  const guard = require('../electron/activationGuard');
  function seed(firstUseAt) {
    fs.rmSync(A.getConfigPath(), { force: true });
    fs.rmSync(A.getShadowPath(), { force: true });
    A.writeActivationConfig({ machineId: 'test-server', activationKey: '', firstUseAt, lastSeenAt: Date.now() });
    guard.clearActivationCache();
  }
  seed(Date.now() - 31 * DAY);
  const port = await new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => { const port = probe.address().port; probe.close(() => resolve(port)); });
  });
  process.env.TRANSLATION_CENTER_PORT = String(port);
  const backend = require('../electron/server');
  server = await backend.startServer();
  const base = `http://127.0.0.1:${port}`;
  async function request(url, status, error, method = 'GET') {
    const response = await fetch(base + url, { method });
    const body = await response.json();
    assert.equal(response.status, status, `${method} ${url}: ${JSON.stringify(body)}`);
    if (error) assert.equal(body.error, error);
    return body;
  }
  await request('/api/health', 200);
  assert.equal((await request('/api/activation-info', 200)).isTrialActive, false);
  for (const url of ['/api/auth/login-users', '/api/tasks', '/api/files/test.pdf', '/api/admin/backup', '/api/reports/overview']) {
    await request(url, 403, 'activation_required');
  }
  await request('/api/tasks', 403, 'activation_required', 'POST');
  await request('/api/auth/login', 403, 'activation_required', 'POST');
  console.log('PASS expired trial blocks HTTP reads, mutations, login, files and backups; health/setup remain available');

  const getInfo = A.getActivationInfo;
  A.getActivationInfo = () => { throw Error('Unreadable state'); };
  guard.clearActivationCache();
  await request('/api/tasks', 503, 'activation_unavailable');
  await request('/api/activation-info', 503, 'activation_unavailable');
  A.getActivationInfo = getInfo;
  await request('/api/tasks', 403, 'activation_required');
  console.log('PASS state read failures deny access and recover without restart');

  sandbox.process.env.TRANSLATION_CENTER_ACTIVATION_TEST_MODE = 'active';
  guard.clearActivationCache();
  await request('/api/auth/login-users', 403, 'activation_required');
  delete sandbox.process.env.TRANSLATION_CENTER_ACTIVATION_TEST_MODE;

  const db = require('../electron/db').getDb();
  const user = db.prepare("SELECT id FROM users WHERE role='admin'").get();
  const token = crypto.randomBytes(24).toString('hex');
  db.prepare('INSERT INTO sessions (user_id,token_hash,expires_at) VALUES (?,?,?)')
    .run(user.id, crypto.createHash('sha256').update(token).digest('hex'), '2099-01-01');
  function socketEvent(expected) {
    const socket = connect(base, { transports: ['websocket'], auth: { token }, reconnection: false, autoConnect: false });
    sockets.push(socket);
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { socket.disconnect(); reject(Error(`Timed out waiting for ${expected}`)); }, 8000);
      socket.once(expected, value => { clearTimeout(timeout); resolve({ socket, value }); });
      socket.connect();
    });
  }
  let result = await socketEvent('connect_error');
  assert.equal(result.value.data.code, 'activation_required');

  // Establish a real session shortly before expiry, then exercise the warm
  // verification cache and an already-connected socket past the deadline.
  const expiryAt = Date.now() + 1500;
  seed(expiryAt - 30 * DAY);
  await request('/api/auth/login-users', 200);
  result = await socketEvent('connect');
  const disconnected = new Promise(resolve => result.socket.once('disconnect', resolve));
  await new Promise(resolve => setTimeout(resolve, Math.max(0, expiryAt - Date.now() + 30)));
  await request('/api/auth/login-users', 403, 'activation_required');
  await Promise.race([disconnected, new Promise((_, reject) => {
    const timeout = setTimeout(() => reject(Error('Expired socket was not disconnected')), 6000);
    disconnected.then(() => clearTimeout(timeout));
  })]);
  console.log('PASS exact expiry with warm cache, rejected socket handshakes and live socket disconnection');

  const key = A.formatKey(crypto.sign(null, Buffer.from('v2:test-server'), pair.privateKey));
  assert.equal(A.validateActivationKey('another-server', key), false);
  assert.equal(A.setActivationKey(key), true);
  // Clients refresh status after the server PC stores its new activation.
  assert.equal((await request('/api/activation-info', 200)).isActivated, true);
  await request('/api/auth/login-users', 200);
  result = await socketEvent('connect');
  result.socket.disconnect();
  console.log('PASS signed activation restores HTTP and socket access without restarting');
}

main().then(() => console.log('Activation enforcement smoke checks passed.')).catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(async () => {
  sockets.forEach(socket => socket.disconnect());
  if (server) await new Promise(resolve => require('../electron/server').getIo().close(resolve));
  fs.rmSync(temp, { recursive: true, force: true });
});
