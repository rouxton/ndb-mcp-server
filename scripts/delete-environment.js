#!/usr/bin/env node

/**
 * Deletes a local NDB .env* profile, then syncs Claude Desktop so the matching
 * server entry (if any) is offered for removal too. Deleting the .env file alone
 * wouldn't affect Claude Desktop, since it only reads its config at its own
 * startup, not live.
 */

import fs from 'fs';
import path from 'path';
import readline from 'readline';
import { listProfiles } from './env-utils.js';
import { syncClaudeConfig } from './sync-claude-config.js';

async function main() {
  const projectDir = process.cwd();
  const profiles = listProfiles(projectDir);

  if (profiles.length === 0) {
    console.log('No .env configuration found — nothing to delete.');
    return;
  }

  // One readline interface for the whole run: creating a second one later against
  // the same (possibly piped) stdin can silently miss input, so this same `ask` is
  // also handed to syncClaudeConfig below instead of letting it create its own.
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const ask = (question) => new Promise((resolve) => rl.question(question, resolve));

  try {
    const requestedName = process.argv[2];
    let target;

    if (requestedName) {
      target = profiles.find((p) => p.name === requestedName);
      if (!target) {
        console.error(`No environment named "${requestedName}" found.`);
        console.error(`Available: ${profiles.map((p) => p.name).join(', ')}`);
        process.exitCode = 1;
        return;
      }
    } else {
      console.log('Which environment do you want to delete?');
      profiles.forEach((p, i) => {
        const label = p.env.NDB_ENVIRONMENT_NAME || p.name;
        console.log(`  ${i + 1}. ${label}  (${p.file})  ${p.env.NDB_BASE_URL || ''}`);
      });
      const choice = (await ask('Enter a number (or environment name), or leave empty to cancel: ')).trim();
      if (!choice) {
        console.log('Cancelled.');
        return;
      }
      const asIndex = Number(choice);
      if (Number.isInteger(asIndex) && asIndex >= 1 && asIndex <= profiles.length) {
        target = profiles[asIndex - 1];
      } else {
        target = profiles.find((p) => p.name === choice);
      }
      if (!target) {
        console.error(`"${choice}" doesn't match any configured environment.`);
        process.exitCode = 1;
        return;
      }
    }

    console.log();
    console.log(`This will permanently delete ${target.file} (NDB_BASE_URL: ${target.env.NDB_BASE_URL || '(not set)'}).`);
    const confirm = (await ask(`Type "${target.name}" to confirm: `)).trim();
    if (confirm !== target.name) {
      console.log('Confirmation did not match — cancelled, nothing deleted.');
      return;
    }

    fs.unlinkSync(path.join(projectDir, target.file));
    console.log(`Deleted ${target.file}.`);

    console.log();
    console.log('Syncing Claude Desktop configuration...');
    try {
      const result = await syncClaudeConfig({ interactive: true, projectDir, ask });
      if (result.removed.includes(target.serverKey)) {
        console.log(`Removed the matching "${target.serverKey}" entry from Claude Desktop.`);
      } else if (result.left.includes(target.serverKey)) {
        console.log(`Kept the "${target.serverKey}" entry in Claude Desktop (you chose not to remove it).`);
      }
    } catch (error) {
      console.error(`Could not sync Claude Desktop configuration: ${error.message}`);
      console.error('The profile was still deleted; run "npm run configure:claude" to sync Claude Desktop later.');
    }
  } finally {
    rl.close();
  }
}

main();
