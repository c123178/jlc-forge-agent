import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * Convert Windows backslashes to forward slashes for lceda-pro CLI paths.
 * @param {string} p
 * @returns {string}
 */
export function toPosixPath(p) {
  return String(p).replace(/\\/g, '/');
}

/**
 * Resolve the D:-first temp directory for temporary --code-file payloads.
 * @returns {string}
 */
export function resolveTempDir() {
  if (process.platform === 'win32') {
    const preferred = 'D:\\CodexData\\tmp';
    try {
      if (fs.existsSync('D:\\')) {
        fs.mkdirSync(preferred, { recursive: true });
        return preferred;
      }
    } catch {
      // Fallback below if D: cannot be created
    }
  }
  return os.tmpdir();
}

/**
 * Locate the lceda-pro / easyeda-pro desktop executable.
 * @returns {string|null}
 */
export function findLcedaExecutable() {
  const envBin = process.env.LCEDA_PRO_BIN || process.env.EASYEDA_PRO_BIN;
  if (envBin && fs.existsSync(envBin)) {
    return envBin;
  }

  const probeCmd = process.platform === 'win32' ? 'where' : 'which';
  for (const name of ['lceda-pro', 'easyeda-pro']) {
    const res = spawnSync(probeCmd, [name], { encoding: 'utf8', windowsHide: true });
    if (res.status === 0 && res.stdout) {
      const first = res.stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
      if (first && fs.existsSync(first)) return first;
    }
  }

  const candidates = process.platform === 'win32'
    ? [
        'E:\\lceda-pro\\lceda-pro.exe',
        'D:\\lceda-pro\\lceda-pro.exe',
        'C:\\Program Files\\lceda-pro\\lceda-pro.exe',
        'C:\\Program Files\\easyeda-pro\\easyeda-pro.exe',
        'C:\\Program Files (x86)\\lceda-pro\\lceda-pro.exe',
        path.join(process.env.LOCALAPPDATA || '', 'Programs', 'lceda-pro', 'lceda-pro.exe'),
        path.join(process.env.LOCALAPPDATA || '', 'Programs', 'easyeda-pro', 'easyeda-pro.exe'),
      ]
    : [
        '/Applications/LCEDA Pro.app/Contents/MacOS/LCEDA Pro',
        '/Applications/EasyEDA Pro.app/Contents/MacOS/EasyEDA Pro',
        '/usr/bin/lceda-pro',
        '/usr/bin/easyeda-pro',
        '/opt/lceda-pro/lceda-pro',
      ];

  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return null;
}

/**
 * Extract the JSON object from CLI stdout/stderr (handles leading blank lines or Electron logs).
 * @param {string} text
 * @returns {any}
 */
function parseJsonEnvelope(text) {
  const trimmed = String(text || '').trim();
  if (!trimmed) {
    throw new Error('Empty output from lceda-pro CLI');
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    const lines = trimmed.split(/\r?\n/).reverse();
    for (const line of lines) {
      const candidate = line.trim();
      if (candidate.startsWith('{') && candidate.endsWith('}')) {
        try {
          return JSON.parse(candidate);
        } catch {
          // continue searching
        }
      }
    }
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
    }
    throw new Error(`Failed to parse JSON from lceda-pro output: ${trimmed.slice(0, 300)}`);
  }
}

/**
 * Execute an lceda-pro CLI command synchronously.
 * @param {string[]} args
 * @param {{ bin?: string, timeoutMs?: number, expectJson?: boolean }} [options]
 * @returns {{ status: number|null, stdout: string, stderr: string, json?: any }}
 */
export function runLceda(args, { bin, timeoutMs = 60000, expectJson = true } = {}) {
  const executable = bin || findLcedaExecutable();
  if (!executable) {
    throw new Error('lceda-pro / easyeda-pro executable not found. Set LCEDA_PRO_BIN or install JLCEDA Pro >= 4.1.70.');
  }

  const res = spawnSync(executable, args, {
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 50 * 1024 * 1024,
  });

  if (res.error) {
    throw new Error(`Failed to spawn ${executable}: ${res.error.message}`);
  }

  const stdout = res.stdout || '';
  const stderr = res.stderr || '';
  if (!expectJson) {
    return { status: res.status, stdout, stderr };
  }

  const json = parseJsonEnvelope(stdout || stderr);
  return { status: res.status, stdout, stderr, json };
}

/**
 * Detect installed client binary and parse its exact version header.
 * @returns {{ found: boolean, bin: string|null, product: string|null, version: string|null, rawHeader: string|null }}
 */
export function detectClient() {
  const bin = findLcedaExecutable();
  if (!bin) {
    return { found: false, bin: null, product: null, version: null, rawHeader: null };
  }
  const { stdout, stderr } = runLceda(['--help'], { bin, expectJson: false, timeoutMs: 15000 });
  const text = stdout || stderr;
  const headerLine = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => /^(JLCEDA Pro|EasyEDA Pro)\s+/i.test(l)) || null;

  let product = null;
  let version = null;
  if (headerLine) {
    const m = headerLine.match(/^(JLCEDA Pro|EasyEDA Pro)\s+([^\s]+)/i);
    if (m) {
      product = m[1];
      version = m[2];
    }
  }
  return { found: true, bin, product, version, rawHeader: headerLine };
}

/**
 * Run `lceda-pro doctor` to probe local bridge/client readiness.
 * @param {{ bin?: string }} [options]
 * @returns {any}
 */
export function doctor(options = {}) {
  const { json } = runLceda(['doctor'], { bin: options.bin, timeoutMs: 15000 });
  return json;
}

/**
 * Run official `lceda-pro format validate` on a single .esch2/.epcb2/.epan2 file.
 * @param {string} filePath
 * @param {{ lenient?: boolean, noSchema?: boolean, maxProblems?: number, bin?: string }} [options]
 * @returns {{ ok: boolean, summary: any, docs: any[], problems: any[], durationMs: number|null, raw: any }}
 */
export function formatValidate(filePath, { lenient = false, noSchema = false, maxProblems = 200, bin } = {}) {
  const args = ['format', 'validate', '--file', toPosixPath(path.resolve(filePath))];
  if (lenient) args.push('--lenient', 'true');
  if (noSchema) args.push('--no-schema', 'true');
  if (typeof maxProblems === 'number') args.push('--max-problems', String(maxProblems));

  const { json } = runLceda(args, { bin, timeoutMs: 30000 });
  if (!json || json.ok !== true) {
    throw new Error(`lceda-pro format validate failed: ${JSON.stringify(json?.error || json)}`);
  }
  const val = json.value || {};
  return {
    ok: Boolean(val.ok),
    summary: val.summary || { error: 0, warning: 0, info: 0, byCode: {} },
    docs: val.docs || [],
    problems: val.problems || [],
    durationMs: json.durationMs ?? null,
    raw: json,
  };
}

/**
 * Open an .eprj3 (or .eprj2/.epro2) project in CLI session mode.
 * @param {string} projectPath
 * @param {{ headless?: boolean, bin?: string, timeoutMs?: number }} [options]
 * @returns {{ sessionId: string, raw: any }}
 */
export function openProject(projectPath, { headless = true, bin, timeoutMs = 60000 } = {}) {
  const resolved = path.resolve(projectPath);
  const args = ['open', '--path', toPosixPath(resolved), '--headless', headless ? 'true' : 'false'];
  const { json } = runLceda(args, { bin, timeoutMs });
  if (!json || json.ok !== true) {
    throw new Error(`lceda-pro open failed: ${JSON.stringify(json?.error || json)}`);
  }
  const sessionId = json.value?.sessionId ?? json.value?.id ?? json.value?.session;
  if (!sessionId) {
    throw new Error(`lceda-pro open succeeded without sessionId: ${JSON.stringify(json)}`);
  }
  return { sessionId: String(sessionId), raw: json };
}

/**
 * Open a bare lceda-pro editor session without loading a project (works in all modes including ONLINE).
 * @param {{ headless?: boolean, bin?: string, timeoutMs?: number }} [options]
 * @returns {{ sessionId: string, raw: any }}
 */
export function openBareEditor({ headless = true, bin, timeoutMs = 30000 } = {}) {
  const args = ['open', '--headless', headless ? 'true' : 'false'];
  const { json } = runLceda(args, { bin, timeoutMs });
  if (!json || json.ok !== true) {
    throw new Error(`lceda-pro bare open failed: ${JSON.stringify(json?.error || json)}`);
  }
  const sessionId = json.value?.sessionId ?? json.value?.id ?? json.value?.session;
  if (!sessionId) {
    throw new Error(`lceda-pro open succeeded without sessionId: ${JSON.stringify(json)}`);
  }
  return { sessionId: String(sessionId), raw: json };
}

/**
 * Query the running lceda-pro run mode (ONLINE / HALF_OFFLINE / OFFLINE).
 * @param {{ bin?: string }} [options]
 * @returns {string|null}
 */
export function queryMode(options = {}) {
  const { json } = runLceda(['mode', 'query'], { bin: options.bin, timeoutMs: 15000 });
  return json?.value?.mode || null;
}

/**
 * List active lceda-pro editor sessions.
 * @param {{ bin?: string }} [options]
 * @returns {any}
 */
export function listSessions(options = {}) {
  const { json } = runLceda(['session', 'list'], { bin: options.bin, timeoutMs: 15000 });
  return json;
}

/**
 * Close an lceda-pro session. Defaults to destroy=true to reclaim headless/CLI windows.
 * @param {string} sessionId
 * @param {{ destroy?: boolean, bin?: string }} [options]
 * @returns {any}
 */
export function closeSession(sessionId, { destroy = true, bin } = {}) {
  const args = ['session', 'close', '--session', String(sessionId), '--destroy', destroy ? 'true' : 'false'];
  const { json } = runLceda(args, { bin, timeoutMs: 15000 });
  return json;
}

/**
 * Invoke arbitrary async JS code inside an open lceda-pro session via a temp --code-file.
 * @param {string} sessionId
 * @param {string} code
 * @param {{ args?: Record<string, any>, timeout?: number, extUuid?: string, fn?: string, bin?: string }} [options]
 * @returns {any}
 */
export function invokeCode(sessionId, code, { args, timeout = 60000, extUuid, fn, bin } = {}) {
  const tmpDir = resolveTempDir();
  const tmpFile = path.join(tmpDir, `jlc-forge-invoke-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.js`);
  fs.writeFileSync(tmpFile, code, 'utf8');

  try {
    const cliArgs = [
      'invoke',
      '--session',
      String(sessionId),
      '--code-file',
      toPosixPath(tmpFile),
      '--timeout',
      String(timeout),
    ];
    if (args !== undefined) {
      cliArgs.push('--args', JSON.stringify(args));
    }
    if (extUuid) cliArgs.push('--ext-uuid', extUuid);
    if (fn) cliArgs.push('--fn', fn);

    const { json } = runLceda(cliArgs, { bin, timeoutMs: timeout + 10000 });
    if (!json || json.ok !== true) {
      throw new Error(`lceda-pro invoke failed: ${JSON.stringify(json?.error || json)}`);
    }
    return json.value;
  } finally {
    try {
      fs.unlinkSync(tmpFile);
    } catch {
      // ignore cleanup error
    }
  }
}
