/**
 * Shared helpers for discovering and reading local NDB .env* profiles.
 * Used by list-environments.js, sync-claude-config.js, and delete-environment.js.
 */

import fs from 'fs';
import path from 'path';

export function unquoteEnvValue(value) {
  if (typeof value !== 'string') return value;
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1);
  }
  return value;
}

export function readEnv(envPath) {
  if (!fs.existsSync(envPath)) return {};
  const lines = fs.readFileSync(envPath, 'utf-8').split('\n');
  const env = {};
  for (const line of lines) {
    if (line.trim() && !line.startsWith('#')) {
      const [k, ...v] = line.split('=');
      env[k.trim()] = unquoteEnvValue(v.join('=').trim());
    }
  }
  return env;
}

export function findEnvFiles(dir) {
  return fs.readdirSync(dir)
    .filter((name) => (name === '.env' || name.startsWith('.env.')) && name !== '.env.example')
    .sort((a, b) => (a === '.env' ? -1 : b === '.env' ? 1 : a.localeCompare(b)));
}

export function envNameFromFile(file) {
  return file === '.env' ? 'default' : file.slice('.env.'.length);
}

export function envFileFromName(name) {
  return name === 'default' ? '.env' : `.env.${name}`;
}

export function serverKeyFromEnvName(name) {
  return name === 'default' ? 'ndb' : `ndb-${name}`;
}

// Reverse of serverKeyFromEnvName: returns the environment name a server key would
// correspond to if it follows our naming convention, or null if it doesn't
// (e.g. an unrelated server entry, or one a user renamed by hand).
export function envNameFromServerKey(key) {
  if (key === 'ndb') return 'default';
  if (key.startsWith('ndb-')) return key.slice('ndb-'.length);
  return null;
}

export function listProfiles(dir) {
  return findEnvFiles(dir).map((file) => {
    const name = envNameFromFile(file);
    return { file, name, serverKey: serverKeyFromEnvName(name), env: readEnv(path.join(dir, file)) };
  });
}
