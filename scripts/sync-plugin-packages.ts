#!/usr/bin/env tsx
// Writes every host's plugin manifest and marketplace file from src/plugin-packages/.
// Runs in prebuild after sync-memory-policy.ts, whose output the packages carry.
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderPackageFiles, syncPackageFiles } from '../src/plugin-packages/files.js';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const { written, removed } = syncPackageFiles(REPO_ROOT);
for (const file of written) console.log(`  synced ${file}`);
for (const file of removed) console.log(`  removed ${file}`);

const changed = written.length + removed.length;
console.log(
  changed === 0
    ? `✓ plugin packages already in sync (${renderPackageFiles(REPO_ROOT).length} files scanned)`
    : `✓ synced ${changed} plugin package file${changed === 1 ? '' : 's'}`
);
