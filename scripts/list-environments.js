#!/usr/bin/env node

/**
 * Lists NDB environments configured as local .env* files.
 * Read-only: never writes to or copies over any .env file.
 */

import fs from 'fs';
import path from 'path';

function unquoteEnvValue(value) {
  if (typeof value !== 'string') return value;
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
    return value.slice(1, -1);
  }
  return value;
}

function readEnv(envPath) {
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

function findEnvFiles(dir) {
  return fs.readdirSync(dir)
    .filter((name) => (name === '.env' || name.startsWith('.env.')) && name !== '.env.example')
    .sort((a, b) => (a === '.env' ? -1 : b === '.env' ? 1 : a.localeCompare(b)));
}

function main() {
  const cwd = process.cwd();
  const files = findEnvFiles(cwd);

  if (files.length === 0) {
    console.log('No .env configuration found.');
    console.log('Run "npm run configure" to create one.');
    return;
  }

  console.log(`Found ${files.length} configuration${files.length > 1 ? 's' : ''}:`);
  console.log();

  for (const file of files) {
    const env = readEnv(path.join(cwd, file));
    const derivedName = file === '.env' ? 'default' : file.slice('.env.'.length);
    const label = env.NDB_ENVIRONMENT_NAME || derivedName;
    const authType = env.NDB_TOKEN ? 'token' : (env.NDB_USERNAME ? 'basic' : '(unset)');

    console.log(`• ${label}  (${file})`);
    console.log(`    NDB_BASE_URL:   ${env.NDB_BASE_URL || '(not set)'}`);
    console.log(`    Authentication: ${authType}`);
    console.log(`    NDB_VERIFY_SSL: ${env.NDB_VERIFY_SSL ?? '(default: true)'}`);

    if (file !== '.env' && !env.NDB_ENVIRONMENT_NAME) {
      console.log(`    ℹ️  No NDB_ENVIRONMENT_NAME set — re-run "npm run configure" for this environment to label it`);
    } else if (env.NDB_ENVIRONMENT_NAME && env.NDB_ENVIRONMENT_NAME !== derivedName) {
      console.log(`    ⚠️  NDB_ENVIRONMENT_NAME ("${env.NDB_ENVIRONMENT_NAME}") differs from the file suffix ("${derivedName}")`);
    }

    console.log();
  }

  console.log('To connect one of these to Claude Desktop as its own MCP server entry:');
  console.log('  npm run configure:claude                  # default .env -> "ndb"');
  console.log('  npm run configure:claude -- <name>        # .env.<name> -> "ndb-<name>"');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
