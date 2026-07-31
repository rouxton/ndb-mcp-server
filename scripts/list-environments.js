#!/usr/bin/env node

/**
 * Lists NDB environments configured as local .env* files.
 * Read-only: never writes to or copies over any .env file.
 */

import { listProfiles } from './env-utils.js';

function main() {
  const profiles = listProfiles(process.cwd());

  if (profiles.length === 0) {
    console.log('No .env configuration found.');
    console.log('Run "npm run configure" to create one.');
    return;
  }

  console.log(`Found ${profiles.length} configuration${profiles.length > 1 ? 's' : ''}:`);
  console.log();

  for (const { file, name, env } of profiles) {
    const label = env.NDB_ENVIRONMENT_NAME || name;
    const authType = env.NDB_TOKEN ? 'token' : (env.NDB_USERNAME ? 'basic' : '(unset)');

    console.log(`• ${label}  (${file})`);
    console.log(`    NDB_BASE_URL:   ${env.NDB_BASE_URL || '(not set)'}`);
    console.log(`    Authentication: ${authType}`);
    console.log(`    NDB_VERIFY_SSL: ${env.NDB_VERIFY_SSL ?? '(default: true)'}`);

    if (file !== '.env' && !env.NDB_ENVIRONMENT_NAME) {
      console.log(`    ℹ️  No NDB_ENVIRONMENT_NAME set — re-run "npm run configure" for this environment to label it`);
    } else if (env.NDB_ENVIRONMENT_NAME && env.NDB_ENVIRONMENT_NAME !== name) {
      console.log(`    ⚠️  NDB_ENVIRONMENT_NAME ("${env.NDB_ENVIRONMENT_NAME}") differs from the file suffix ("${name}")`);
    }

    console.log();
  }

  console.log('Run "npm run configure:claude" to sync all of these into Claude Desktop.');
  console.log('Run "npm run configure:delete" to remove one.');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
