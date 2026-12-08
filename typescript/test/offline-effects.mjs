// Preload only in offline tests. A swallowed transport error must still fail the process.
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { isIP, Socket } from 'node:net';
import { basename } from 'node:path';

function forbidden(operation) {
  const message = 'Unexpected offline test operation: ' + operation;
  process.stderr.write(message + '\n');
  process.exitCode = 1;
  process.on('exit', () => { process.exitCode = 1; });
  throw new Error(message);
}

function loopback(host) {
  return host === 'localhost' || host === '::1' || host === '[::1]' ||
    (isIP(host) === 4 && host.startsWith('127.'));
}

const originalFetch = globalThis.fetch;
globalThis.fetch = async function (input, init) {
  const url = new URL(input instanceof Request ? input.url : input);
  if (!loopback(url.hostname)) forbidden('fetch ' + url.hostname);
  return originalFetch(input, init);
};

const originalConnect = Socket.prototype.connect;
Socket.prototype.connect = function (...args) {
  // Node's HTTP client can pass the normalized [options, callback] form.
  const [target, host] = Array.isArray(args[0]) ? args[0] : args;
  const hostname = target && typeof target === 'object' ? target.host : host;
  if (typeof hostname === 'string' && !loopback(hostname)) forbidden('socket ' + hostname);
  return originalConnect.apply(this, args);
};

// Keychain uses spawnSync with its own fixed PATH, bypassing PATH-based stubs.
const originalSpawnSync = childProcess.spawnSync;
childProcess.spawnSync = function (file, ...args) {
  if (basename(file) === 'security') forbidden('Keychain security');
  return originalSpawnSync.call(this, file, ...args);
};
syncBuiltinESMExports();
