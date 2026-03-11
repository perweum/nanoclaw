#!/usr/bin/env npx tsx
/**
 * Pre-flight validator for bot swarms.
 *
 * Checks that all groups in a swarm blueprint are properly configured:
 * - Folders exist on disk
 * - CLAUDE.md present
 * - Registered in the database
 * - Additional mounts exist and are within the allowlist
 * - Shared workspace folders exist
 * - Sub-bots have outputJid set
 * - IPC data directories exist
 *
 * Usage:
 *   npx tsx scripts/validate-swarm.ts                  # validate all groups with blueprints
 *   npx tsx scripts/validate-swarm.ts github_reviewer  # validate one group
 *   npx tsx scripts/validate-swarm.ts --smoke slack_main  # run smoke test (WIP)
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';

const HOME = os.homedir();
const NANOCLAW_ROOT = path.join(HOME, 'nanoclaw');
const GROUPS_DIR = path.join(NANOCLAW_ROOT, 'groups');
const DATA_IPC_DIR = path.join(NANOCLAW_ROOT, 'data', 'ipc');
const DB_PATH = path.join(NANOCLAW_ROOT, 'store', 'messages.db');
const ALLOWLIST_PATH = path.join(HOME, '.config', 'nanoclaw', 'mount-allowlist.json');

// ── ANSI colours ──────────────────────────────────────────────────────────────
const GREEN  = (s: string) => `\x1b[32m${s}\x1b[0m`;
const RED    = (s: string) => `\x1b[31m${s}\x1b[0m`;
const YELLOW = (s: string) => `\x1b[33m${s}\x1b[0m`;
const BOLD   = (s: string) => `\x1b[1m${s}\x1b[0m`;
const DIM    = (s: string) => `\x1b[2m${s}\x1b[0m`;

const PASS = GREEN('✓');
const FAIL = RED('✗');
const WARN = YELLOW('⚠');

interface Check {
  label: string;
  status: 'pass' | 'fail' | 'warn';
  detail?: string;
}

// ── Allowlist types ───────────────────────────────────────────────────────────
interface AllowedRoot {
  path: string;
  readOnly?: boolean;
}
interface MountAllowlist {
  allowedRoots: AllowedRoot[];
  blockedPatterns: string[];
  nonMainReadOnly?: boolean;
}

// ── DB row types ──────────────────────────────────────────────────────────────
interface GroupRow {
  jid: string;
  name: string;
  folder: string;
  is_main: number;
  container_config: string | null;
}

interface ContainerConfig {
  outputJid?: string;
  additionalMounts?: { hostPath: string; containerPath?: string; readonly?: boolean }[];
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function exists(p: string): boolean {
  return fs.existsSync(p);
}

function expandPath(p: string): string {
  if (p.startsWith('~/')) return path.join(HOME, p.slice(2));
  if (p.startsWith('~')) return path.join(HOME, p.slice(1));
  return p;
}

function isUnderAllowedRoot(hostPath: string, allowlist: MountAllowlist): boolean {
  return allowlist.allowedRoots.some(root => {
    const expanded = expandPath(root.path);
    return hostPath === expanded || hostPath.startsWith(expanded + path.sep);
  });
}

function matchesBlockedPattern(hostPath: string, patterns: string[]): string | null {
  for (const pattern of patterns) {
    if (hostPath.includes(pattern)) return pattern;
  }
  return null;
}

// ── Load resources ────────────────────────────────────────────────────────────
function loadAllowlist(): MountAllowlist | null {
  if (!exists(ALLOWLIST_PATH)) return null;
  try {
    return JSON.parse(fs.readFileSync(ALLOWLIST_PATH, 'utf8'));
  } catch {
    return null;
  }
}

function loadDb(): Database.Database | null {
  if (!exists(DB_PATH)) return null;
  try {
    return new Database(DB_PATH, { readonly: true });
  } catch {
    return null;
  }
}

function getAllGroups(db: Database.Database): Map<string, GroupRow> {
  const rows = db.prepare('SELECT jid, name, folder, is_main, container_config FROM registered_groups').all() as GroupRow[];
  const map = new Map<string, GroupRow>();
  for (const row of rows) map.set(row.folder, row);
  return map;
}

function readBlueprint(folder: string): any | null {
  const p = path.join(GROUPS_DIR, folder, 'blueprint.json');
  if (!exists(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

// ── Per-group validation ──────────────────────────────────────────────────────
function validateGroup(
  folder: string,
  dbGroups: Map<string, GroupRow>,
  allowlist: MountAllowlist | null,
): { checks: Check[]; childFolders: string[] } {
  const checks: Check[] = [];
  const childFolders: string[] = [];
  const groupDir = path.join(GROUPS_DIR, folder);

  // 1. Folder exists
  checks.push({
    label: 'Group folder exists',
    status: exists(groupDir) ? 'pass' : 'fail',
    detail: exists(groupDir) ? groupDir : `Missing: ${groupDir}`,
  });

  // 2. CLAUDE.md exists
  const claudeMd = path.join(groupDir, 'CLAUDE.md');
  checks.push({
    label: 'CLAUDE.md present',
    status: exists(claudeMd) ? 'pass' : 'warn',
    detail: exists(claudeMd) ? undefined : 'No CLAUDE.md — agent will have no instructions',
  });

  // 3. Registered in DB
  const row = dbGroups.get(folder);
  checks.push({
    label: 'Registered in database',
    status: row ? 'pass' : 'warn',
    detail: row ? `JID: ${row.jid}` : 'Not registered — group will not run until deployed/registered',
  });

  // 4. Container config checks
  if (row?.container_config) {
    let config: ContainerConfig = {};
    try {
      config = JSON.parse(row.container_config);
    } catch {
      checks.push({ label: 'container_config', status: 'fail', detail: 'Invalid JSON in container_config' });
    }

    // outputJid (required for sub-bots / non-main)
    if (!row.is_main) {
      checks.push({
        label: 'outputJid set',
        status: config.outputJid ? 'pass' : 'fail',
        detail: config.outputJid ? `→ ${config.outputJid}` : 'Missing outputJid — bot has nowhere to send messages',
      });
    }

    // additionalMounts
    if (config.additionalMounts?.length) {
      for (const mount of config.additionalMounts) {
        const hostPath = expandPath(mount.hostPath);
        const label = `Mount: ${mount.containerPath ?? path.basename(hostPath)}`;

        // a. Path exists
        if (!exists(hostPath)) {
          checks.push({ label, status: 'fail', detail: `Host path missing: ${hostPath}` });
          continue;
        }

        // b. Within allowlist
        if (allowlist) {
          const blocked = matchesBlockedPattern(hostPath, allowlist.blockedPatterns);
          if (blocked) {
            checks.push({ label, status: 'fail', detail: `Blocked by pattern "${blocked}": ${hostPath}` });
          } else if (!isUnderAllowedRoot(hostPath, allowlist)) {
            checks.push({ label, status: 'fail', detail: `Not in allowlist — add to ${ALLOWLIST_PATH}: ${hostPath}` });
          } else {
            checks.push({ label, status: 'pass', detail: `${hostPath} → /workspace/extra/${mount.containerPath}` });
          }
        } else {
          checks.push({ label, status: 'warn', detail: `Allowlist missing — cannot verify: ${hostPath}` });
        }
      }
    }
  } else if (row && !row.is_main) {
    checks.push({
      label: 'container_config',
      status: 'warn',
      detail: 'No container_config — outputJid may not be set',
    });
  }

  // 5. IPC data directory
  const ipcDir = path.join(DATA_IPC_DIR, folder);
  checks.push({
    label: 'IPC directory exists',
    status: exists(ipcDir) ? 'pass' : 'warn',
    detail: exists(ipcDir) ? ipcDir : `Will be created on first run: ${ipcDir}`,
  });

  // 6. Blueprint checks
  const blueprint = readBlueprint(folder);
  if (blueprint) {
    checks.push({ label: 'blueprint.json valid', status: 'pass' });

    // Collect swimlane child folders
    for (const node of blueprint.nodes ?? []) {
      if (node.type === 'swimlane' && node.data?.groupFolder && node.data.groupFolder !== folder) {
        childFolders.push(node.data.groupFolder);
      }
    }
    if (childFolders.length) {
      checks.push({ label: `Sub-bots in blueprint`, status: 'pass', detail: childFolders.join(', ') });
    }

    // Check agent_handoff output nodes have targetFolder
    for (const node of blueprint.nodes ?? []) {
      if (node.type === 'output' && node.data?.destination === 'agent_handoff') {
        const tf = node.data?.targetFolder;
        checks.push({
          label: `Handoff target: ${node.data?.label ?? node.id}`,
          status: tf ? 'pass' : 'fail',
          detail: tf ? `→ ${tf}` : 'agent_handoff output has no targetFolder',
        });
      }
    }
  }

  return { checks, childFolders };
}

// ── Main ──────────────────────────────────────────────────────────────────────
function main() {
  const args = process.argv.slice(2);
  const targetFolder = args.find(a => !a.startsWith('--'));
  const allFolders: string[] = [];

  if (targetFolder) {
    allFolders.push(targetFolder);
  } else {
    // All groups with blueprints
    for (const entry of fs.readdirSync(GROUPS_DIR, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        const bp = path.join(GROUPS_DIR, entry.name, 'blueprint.json');
        if (exists(bp)) allFolders.push(entry.name);
      }
    }
  }

  const allowlist = loadAllowlist();
  const db = loadDb();
  const dbGroups = db ? getAllGroups(db) : new Map<string, GroupRow>();

  // Global checks
  console.log(BOLD('\n── Global infrastructure ──────────────────────────────────'));
  printCheck({
    label: 'Mount allowlist',
    status: allowlist ? 'pass' : 'fail',
    detail: allowlist ? ALLOWLIST_PATH : `Missing: ${ALLOWLIST_PATH}`,
  });
  printCheck({
    label: 'Database reachable',
    status: db ? 'pass' : 'fail',
    detail: db ? DB_PATH : `Missing or unreadable: ${DB_PATH}`,
  });
  printCheck({
    label: 'IPC base directory',
    status: exists(DATA_IPC_DIR) ? 'pass' : 'warn',
    detail: exists(DATA_IPC_DIR) ? DATA_IPC_DIR : `Will be created on first run: ${DATA_IPC_DIR}`,
  });
  if (allowlist) {
    console.log(DIM(`   Allowed roots: ${allowlist.allowedRoots.map(r => r.path).join(', ')}`));
    if (allowlist.nonMainReadOnly) {
      printCheck({
        label: 'nonMainReadOnly',
        status: 'warn',
        detail: 'All non-main mounts forced read-only — sub-bots (coder etc.) cannot write to repos or shared workspace',
      });
    }
  }

  let totalFail = 0;
  let totalWarn = 0;
  const visited = new Set<string>();

  function validateAndPrint(folder: string, indent = '') {
    if (visited.has(folder)) return;
    visited.add(folder);

    console.log(BOLD(`\n${indent}── ${folder} ──────────────────────────────────────────────`));
    const { checks, childFolders } = validateGroup(folder, dbGroups, allowlist);

    for (const check of checks) {
      printCheck(check, indent);
      if (check.status === 'fail') totalFail++;
      if (check.status === 'warn') totalWarn++;
    }

    // Recurse into child bots
    for (const child of childFolders) {
      validateAndPrint(child, indent + '  ');
    }
  }

  for (const folder of allFolders) {
    validateAndPrint(folder);
  }

  // Summary
  console.log('\n' + BOLD('── Summary ────────────────────────────────────────────────'));
  if (totalFail === 0 && totalWarn === 0) {
    console.log(GREEN('All checks passed. Swarm is ready to deploy.'));
  } else {
    if (totalFail > 0) console.log(RED(`${totalFail} failure(s) — fix these before running the swarm.`));
    if (totalWarn > 0) console.log(YELLOW(`${totalWarn} warning(s) — swarm may work but review these.`));
  }
  console.log('');

  if (db) db.close();
  process.exit(totalFail > 0 ? 1 : 0);
}

function printCheck(check: Check, indent = '') {
  const icon = check.status === 'pass' ? PASS : check.status === 'fail' ? FAIL : WARN;
  const detail = check.detail ? DIM(` — ${check.detail}`) : '';
  console.log(`  ${indent}${icon} ${check.label}${detail}`);
}

main();
