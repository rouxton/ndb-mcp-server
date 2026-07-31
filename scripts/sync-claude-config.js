#!/usr/bin/env node

/**
 * Syncs every local NDB .env* profile into Claude Desktop's MCP server config:
 * one entry per profile ("ndb" for the default .env, "ndb-<name>" for .env.<name>),
 * created or updated with that profile's current values.
 *
 * Entries that look like ours ("ndb" / "ndb-<name>") but have no matching profile
 * file anymore are offered for removal (with confirmation) — this is how deleting
 * a profile actually takes effect in Claude Desktop, since Claude Desktop only
 * reads this file at its own startup, not live.
 *
 * Other mcpServers entries (unrelated servers, or ones a user renamed by hand) are
 * never touched.
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import readline from 'readline';
import { listProfiles, envNameFromServerKey } from './env-utils.js';

// Creating more than one readline.createInterface() against process.stdin in the
// same process is unreliable when stdin is piped (not a TTY) — the second
// interface can miss input the first one already consumed from the pipe. Callers
// that also prompt for something else (e.g. delete-environment.js) should create
// one interface themselves and pass its question-asking function in via opts.ask.
function defaultAsk(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer);
    });
  });
}

function getClaudeConfigPath() {
  const platform = os.platform();
  if (platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json');
  }
  if (platform === 'win32') {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'Claude', 'claude_desktop_config.json');
  }
  return path.join(os.homedir(), '.config', 'Claude', 'claude_desktop_config.json');
}

function loadConfig(configFile) {
  if (!fs.existsSync(configFile)) return { mcpServers: {} };
  const content = fs.readFileSync(configFile, 'utf-8');
  if (!content.trim()) return { mcpServers: {} };
  const config = JSON.parse(content);
  if (!config.mcpServers) config.mcpServers = {};
  return config;
}

function backupConfig(configFile) {
  if (!fs.existsSync(configFile)) return null;
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const timestamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const backupFile = `${configFile}.backup.${timestamp}`;
  fs.copyFileSync(configFile, backupFile);
  return backupFile;
}

/**
 * @param {object} [opts]
 * @param {boolean} [opts.interactive=true] - ask before removing stale entries; if false, they're left untouched and just reported.
 * @param {string} [opts.projectDir] - defaults to process.cwd()
 * @param {(question: string) => Promise<string>} [opts.ask] - question-asking function to reuse when a caller already owns a readline interface.
 */
export async function syncClaudeConfig(opts = {}) {
  const { interactive = true, projectDir = process.cwd(), ask = defaultAsk } = opts;

  const profiles = listProfiles(projectDir);
  const distIndex = path.join(projectDir, 'dist', 'index.js');

  if (profiles.length > 0 && !fs.existsSync(distIndex)) {
    throw new Error(`Built server not found at ${distIndex} — run "npm run build" first`);
  }

  const configFile = getClaudeConfigPath();
  const config = loadConfig(configFile);
  const profileKeys = new Set(profiles.map((p) => p.serverKey));

  const added = [];
  const updated = [];
  for (const profile of profiles) {
    const isNew = !config.mcpServers[profile.serverKey];
    config.mcpServers[profile.serverKey] = {
      command: 'node',
      args: [distIndex],
      env: { ...profile.env }
    };
    (isNew ? added : updated).push(profile.serverKey);
  }

  // Entries that look like ours but no longer have a matching profile file.
  const staleCandidates = Object.keys(config.mcpServers).filter((key) => (
    envNameFromServerKey(key) !== null && !profileKeys.has(key)
  ));

  const removed = [];
  const left = [];
  if (staleCandidates.length > 0) {
    if (interactive) {
      console.log();
      console.log('The following Claude Desktop entries no longer have a matching local .env file:');
      for (const key of staleCandidates) {
        console.log(`  - ${key}`);
      }
      console.log('(If you created one of these by hand without a local .env file, answer "no" to keep it.)');
      const answer = (await ask('Remove them from Claude Desktop? (yes/no) [no]: ')).trim().toLowerCase();
      if (answer === 'yes' || answer === 'y') {
        for (const key of staleCandidates) {
          delete config.mcpServers[key];
          removed.push(key);
        }
      } else {
        left.push(...staleCandidates);
      }
    } else {
      left.push(...staleCandidates);
    }
  }

  if (profiles.length === 0 && removed.length === 0) {
    return { configFile, backupFile: null, added, updated, removed, left };
  }

  fs.mkdirSync(path.dirname(configFile), { recursive: true });
  const backupFile = backupConfig(configFile);
  fs.writeFileSync(configFile, JSON.stringify(config, null, 2) + '\n');

  return { configFile, backupFile, added, updated, removed, left };
}

async function main() {
  try {
    const result = await syncClaudeConfig({ interactive: true });
    console.log();
    if (result.added.length === 0 && result.updated.length === 0 && result.removed.length === 0) {
      console.log('Nothing to sync: no local .env profiles found, and no matching Claude Desktop entries to clean up.');
      console.log('Run "npm run configure" to create one.');
      return;
    }
    console.log(`Claude Desktop configuration updated: ${result.configFile}`);
    if (result.backupFile) console.log(`Backup created: ${result.backupFile}`);
    if (result.added.length) console.log(`Added:   ${result.added.join(', ')}`);
    if (result.updated.length) console.log(`Updated: ${result.updated.join(', ')}`);
    if (result.removed.length) console.log(`Removed: ${result.removed.join(', ')}`);
    if (result.left.length) console.log(`Kept (declined removal): ${result.left.join(', ')}`);
  } catch (error) {
    console.error('Failed to sync Claude Desktop configuration:', error.message);
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
