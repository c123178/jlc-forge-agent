import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { formatValidate } from '../cli/lceda-cli.mjs';
import { parseLogText, resolveEprj3Paths } from './parser.mjs';

/**
 * Generate a 16-char lowercase hex ID matching EasyEDA Pro V3 element/doc IDs.
 * @returns {string}
 */
export function hex16() {
  return crypto.randomBytes(8).toString('hex');
}

/**
 * Resolve D:-first snapshot directory.
 * @returns {string}
 */
export function resolveSnapshotRoot() {
  if (process.platform === 'win32' && fs.existsSync('D:\\')) {
    const dir = 'D:\\CodexData\\tmp\\jlc-forge-snapshots';
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }
  const dir = path.join(os.tmpdir(), 'jlc-forge-snapshots');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Format a single V3 JSON-Lines log record with trailing pipe.
 * @param {{ type: string, ticket?: number, id?: string }} head
 * @param {Record<string, any>|''|null} body
 * @returns {string}
 */
export function formatRecord(head, body) {
  if (body === '' || body === null) {
    return `${JSON.stringify(head)}|||`;
  }
  return `${JSON.stringify(head)}||${JSON.stringify(body)}|`;
}

/**
 * Create a deletion tombstone line for an atom (forbidden for META).
 * @param {string} type
 * @param {string} id
 * @param {number} ticket
 * @returns {string}
 */
export function tombstoneRecord(type, id, ticket) {
  if (type === 'META') {
    throw new Error('Tombstoning META with empty string is forbidden in V3 format.');
  }
  return formatRecord({ type, ticket, id }, '');
}

/**
 * Create an isolated backup snapshot of an `.eprj3` project directory on D:\CodexData\tmp.
 * @param {string} projectDir
 * @returns {string} snapshotDir
 */
export function createSnapshot(projectDir) {
  const { projectDir: resolvedDir } = resolveEprj3Paths(projectDir);
  const root = resolveSnapshotRoot();
  const snapDir = path.join(root, `snap-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`);
  fs.cpSync(resolvedDir, snapDir, { recursive: true });
  return snapDir;
}

/**
 * Restore an `.eprj3` project directory from a snapshot.
 * @param {string} snapshotDir
 * @param {string} projectDir
 */
export function restoreSnapshot(snapshotDir, projectDir) {
  if (!fs.existsSync(snapshotDir)) {
    throw new Error(`Snapshot directory missing: ${snapshotDir}`);
  }
  const entries = fs.readdirSync(projectDir);
  for (const name of entries) {
    fs.rmSync(path.join(projectDir, name), { recursive: true, force: true });
  }
  fs.cpSync(snapshotDir, projectDir, { recursive: true });
}

/**
 * Read raw non-empty lines from a V3 log file.
 * @param {string} filePath
 * @returns {string[]}
 */
export function readRawLines(filePath) {
  return fs
    .readFileSync(filePath, 'utf8')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

/**
 * Write V3 log lines using strict LF line endings.
 * @param {string} filePath
 * @param {string[]} lines
 */
export function writeRawLines(filePath, lines) {
  fs.writeFileSync(filePath, lines.join('\n') + '\n', 'utf8');
}

/**
 * Insert embedded library documents (SYMBOL/FOOTPRINT/DEVICE) before the main doc DOCHEAD
 * if their document UUID is not already present in the container file.
 * @param {string} filePath
 * @param {Array<{ uuid: string, lines: string[] }>} libDocs
 * @returns {number} insertedCount
 */
export function insertLibraryDocsIfMissing(filePath, libDocs) {
  const existing = readRawLines(filePath);
  const parsed = parseLogText(existing.join('\n'));
  const presentUuids = new Set(parsed.docs.map((d) => d.uuid).filter(Boolean));

  const linesToInsert = [];
  let insertedCount = 0;
  for (const doc of libDocs) {
    if (!doc?.uuid || presentUuids.has(doc.uuid)) continue;
    presentUuids.add(doc.uuid);
    linesToInsert.push(...doc.lines);
    insertedCount += 1;
  }
  if (linesToInsert.length === 0) return 0;

  let lastDocheadIdx = -1;
  for (let i = existing.length - 1; i >= 0; i -= 1) {
    if (existing[i].startsWith('{"type":"DOCHEAD"') || existing[i].includes('"type":"DOCHEAD"')) {
      lastDocheadIdx = i;
      break;
    }
  }
  if (lastDocheadIdx < 0) {
    throw new Error(`No DOCHEAD found in ${filePath}`);
  }

  const nextLines = [
    ...existing.slice(0, lastDocheadIdx),
    ...linesToInsert,
    ...existing.slice(lastDocheadIdx),
  ];
  writeRawLines(filePath, nextLines);
  return insertedCount;
}

/**
 * Append new/updated V3 records to the main (last) document in a `.esch2` or `.epcb2` file.
 * Automatically manages monotonically increasing ticket numbers within the main document.
 * @param {string} filePath
 * @param {(ctx: { doc: any, nextTicket: () => number }) => string[]} buildLinesFn
 * @returns {number} appendedCount
 */
export function appendRecordsToMainDoc(filePath, buildLinesFn) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const { docs } = parseLogText(raw);
  if (docs.length === 0) {
    throw new Error(`No DOCHEAD documents found in ${filePath}`);
  }
  const mainDoc = docs[docs.length - 1];
  let ticket = mainDoc.maxTicket || 1;
  const nextTicket = () => {
    ticket += 1;
    return ticket;
  };

  const newLines = buildLinesFn({ doc: mainDoc, nextTicket }) || [];
  if (newLines.length === 0) return 0;

  const existing = readRawLines(filePath);
  writeRawLines(filePath, [...existing, ...newLines]);
  return newLines.length;
}

/**
 * Upgrade missing required V3 schema fields in legacy/template `.esch2` or `.epcb2` files
 * (e.g., SCH_PAGE CANVAS, PCB PREFERENCE.preferenceConfig, PCB PRIMITIVE.display)
 * so strict `lceda-pro format validate` passes with 0 errors.
 * @param {string} filePath
 * @returns {{ changed: boolean, fixes: string[] }}
 */
export function upgradeLegacySchemaDefaults(filePath) {
  const lines = readRawLines(filePath);
  const { docs } = parseLogText(lines.join('\n'));
  if (docs.length === 0) return { changed: false, fixes: [] };

  const mainDoc = docs[docs.length - 1];
  const fixes = [];
  let changed = false;

  if (mainDoc.docType === 'SCH_PAGE' && !mainDoc.atoms.has('CANVAS\u0000CANVAS')) {
    let lastDocheadIdx = -1;
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (lines[i].includes('"type":"DOCHEAD"') && lines[i].includes('"SCH_PAGE"')) {
        lastDocheadIdx = i;
        break;
      }
    }
    if (lastDocheadIdx >= 0) {
      const canvasLine = formatRecord({ type: 'CANVAS', ticket: 1, id: 'CANVAS' }, { originX: 0, originY: 0 });
      lines.splice(lastDocheadIdx + 1, 0, canvasLine);
      changed = true;
      fixes.push('Inserted missing SCH_PAGE CANVAS record');
    }
  }

  if (mainDoc.docType === 'PCB') {
    let ticket = mainDoc.maxTicket || 1;
    const extra = [];

    const pref = mainDoc.atoms.get('PREFERENCE\u0000PREFERENCE');
    if (pref && pref.data && pref.data.preferenceConfig === undefined) {
      ticket += 1;
      extra.push(
        formatRecord(
          { type: 'PREFERENCE', ticket, id: 'PREFERENCE' },
          { ...pref.data, preferenceConfig: '' },
        ),
      );
      fixes.push('Patched PREFERENCE.preferenceConfig = ""');
    }

    for (const atom of mainDoc.atoms.values()) {
      if (atom.type !== 'PRIMITIVE') continue;
      if (atom.data && atom.data.display === undefined) {
        ticket += 1;
        extra.push(
          formatRecord(
            { type: 'PRIMITIVE', ticket, id: atom.id },
            { ...atom.data, display: true },
          ),
        );
        fixes.push(`Patched PRIMITIVE ${atom.id} display = true`);
      }
    }

    if (extra.length > 0) {
      lines.push(...extra);
      changed = true;
    }
  }

  if (changed) {
    writeRawLines(filePath, lines);
  }
  return { changed, fixes };
}

/**
 * Execute a project mutation transactionally:
 * snapshot -> mutate -> validate modified files with `lceda-pro format validate` -> rollback on failure.
 * @param {string} targetPath
 * @param {(ctx: { projectDir: string, indexFile: string }) => Promise<{ modifiedFiles?: string[], [k: string]: any }> | { modifiedFiles?: string[], [k: string]: any }} mutatorFn
 * @param {{ validate?: boolean, lenient?: boolean, keepSnapshot?: boolean }} [options]
 */
export async function transactionalModifyProject(
  targetPath,
  mutatorFn,
  { validate = true, lenient = false, keepSnapshot = false } = {},
) {
  const { projectDir, indexFile } = resolveEprj3Paths(targetPath);
  const snapshotDir = createSnapshot(projectDir);

  try {
    const result = await mutatorFn({ projectDir, indexFile });
    const filesToCheck = Array.isArray(result?.modifiedFiles) ? result.modifiedFiles : [];
    const validations = [];

    if (validate && filesToCheck.length > 0) {
      for (const f of filesToCheck) {
        if (!fs.existsSync(f)) continue;
        const v = formatValidate(f, { lenient });
        validations.push({ file: path.relative(projectDir, f), ...v });
        if (!v.ok) {
          throw new Error(
            `Format validation failed for ${path.basename(f)} (${v.summary?.error || 0} errors): ${JSON.stringify(v.problems.slice(0, 5))}`,
          );
        }
      }
    }

    return {
      ok: true,
      rolledBack: false,
      snapshotDir: keepSnapshot ? snapshotDir : null,
      validations,
      result,
    };
  } catch (err) {
    restoreSnapshot(snapshotDir, projectDir);
    throw Object.assign(new Error(`Transaction rolled back: ${err.message}`), {
      rolledBack: true,
      cause: err,
    });
  } finally {
    if (!keepSnapshot && fs.existsSync(snapshotDir)) {
      fs.rmSync(snapshotDir, { recursive: true, force: true });
    }
  }
}
