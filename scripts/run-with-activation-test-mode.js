#!/usr/bin/env node

const { spawn } = require('child_process');

const mode = String(process.argv[2] || '').trim().toLowerCase();
const commandArgs = process.argv.slice(3);
const supportedModes = new Set(['expired', 'active', 'clock-rolled-back']);

if (!supportedModes.has(mode) || commandArgs.length === 0) {
  console.error('Usage: node scripts/run-with-activation-test-mode.js <expired|active|clock-rolled-back> <command> [args...]');
  process.exit(1);
}

let [command, ...args] = commandArgs;

if (process.platform === 'win32' && command.toLowerCase() === 'npm') {
  command = 'npm.cmd';
}

const child = spawn(command, args, {
  stdio: 'inherit',
  env: {
    ...process.env,
    TRANSLATION_CENTER_ACTIVATION_TEST_MODE: mode,
  },
});

child.on('error', (error) => {
  console.error(`Failed to start command "${command}": ${error.message}`);
  process.exit(1);
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
