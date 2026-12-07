import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  VENDOR_REGISTRY,
  detectAvailableVendors,
  extractJsonObject,
  invokeVendor,
} from '../src/agent/llm-runner.mjs';
import { SUPPORTED_DOMAINS } from '../src/compiler/spec-schema.mjs';
import { compileWish } from '../src/compiler/wish-compiler.mjs';
import { reviseProject } from '../src/compiler/revise-engine.mjs';
import { reviewProject } from '../src/review/engine.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const LOGS_DIR = path.join(__dirname, 'logs');
const DEFAULT_MATRIX = path.join(__dirname, 'compatibility-matrix.md');

const SYSTEM_PROMPT = [
  'You are the intent-planning front-end for JLC-Forge (an EasyEDA Pro EDA hardware Agent).',
  'Always respond with ONE valid JSON object only (no extra prose outside JSON).',
  `Supported compile domains: ${SUPPORTED_DOMAINS.join(', ')}.`,
  'Never invent custom footprints, never claim SPICE/EM simulation, and never fabricate passes.',
].join('\n');

function parseArgs(argv) {
  const opts = { vendors: 'auto', out: DEFAULT_MATRIX, preferCli: false, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--vendors' && argv[i + 1]) opts.vendors = argv[++i];
    else if (argv[i] === '--out' && argv[i + 1]) opts.out = path.resolve(argv[++i]);
    else if (argv[i] === '--prefer-cli') opts.preferCli = true;
    else if (argv[i] === '--json') opts.json = true;
  }
  return opts;
}

export async function runVendorBenchmark(vendorId, { model, preferCli = false } = {}) {
  const tmpBase = fs.existsSync('D:\\')
    ? `D:\\CodexData\\tmp\\jlc-forge-eval-${vendorId}-${Date.now()}`
    : `/tmp/jlc-forge-eval-${vendorId}-${Date.now()}`;
  fs.mkdirSync(tmpBase, { recursive: true });

  const tasks = [];
  const startAll = Date.now();
  let observedModel = model || VENDOR_REGISTRY[vendorId]?.defaultModel || null;
  let adapterType = null;

  try {
    // Task 1: Wish intent -> CircuitSpec parameters -> compileWish + strict formatValidate + DFM review
    const prompt1 = [
      'Task 1 (wish-intent): Parse this hardware request into JSON with exact keys:',
      '{ "domain": one of ["typec-ldo-power","ne555-astable","i2c-sensor-hub","mcu-min-system"], "widthMm": number, "heightMm": number, "powerWidthMil": number }',
      'User request: "Design a 40x25mm USB Type-C 5V to 3.3V power module with 22mil power traces."',
    ].join('\n');
    const r1 = await invokeVendor(vendorId, { systemPrompt: SYSTEM_PROMPT, userPrompt: prompt1, model, preferCli });
    if (r1.skipped) {
      return { vendor: vendorId, status: 'skipped', reason: r1.error, tasks: [] };
    }
    adapterType = r1.adapterType;
    if (r1.actualModel) observedModel = r1.actualModel;

    let t1Ok = false;
    let t1Details = r1.error || '';
    const wishDir = path.join(tmpBase, 't1-wish');
    if (r1.ok) {
      try {
        const parsed = extractJsonObject(r1.text);
        const compiled = await compileWish('Type-C 5V to 3.3V power module', wishDir, {
          domain: parsed.domain,
          widthMm: Number(parsed.widthMm),
          heightMm: Number(parsed.heightMm),
          powerWidthMil: Number(parsed.powerWidthMil),
          projectName: `eval_${vendorId}_n1`,
        });
        t1Ok = Boolean(compiled.ok && compiled.domain === 'typec-ldo-power' && compiled.review.counts.error === 0);
        t1Details = `domain=${parsed.domain}, size=${parsed.widthMm}x${parsed.heightMm}mm, compileOk=${compiled.ok}, fmtErr=${compiled.formatChecks.reduce((a, b) => a + b.errors, 0)}`;
      } catch (err) {
        t1Details = `Validation/compile failed: ${err.message}`;
      }
    }
    tasks.push({
      id: 'wish-intent',
      prompt: prompt1,
      command: r1.command,
      actualModel: r1.actualModel,
      durationMs: r1.durationMs,
      rawResponse: r1.text || null,
      ok: t1Ok,
      details: t1Details,
    });

    // Ensure baseline board exists for Task 2 even if Task 1 failed
    const ecoDir = path.join(tmpBase, 't2-eco');
    if (t1Ok && fs.existsSync(wishDir)) {
      fs.cpSync(wishDir, ecoDir, { recursive: true });
    } else {
      await compileWish('做一个40x25mm的Type-C 5V转3.3V电源板', ecoDir, { projectName: `eval_${vendorId}_base` });
    }

    // Task 2: Incremental ECO instruction -> reviseProject
    const prompt2 = [
      'Task 2 (revise-eco): Convert this ECO instruction into JSON with exact keys:',
      '{ "resizeBoard": { "widthMm": number, "heightMm": number }, "widenNet": { "net": string, "widthMil": number }, "versionLabel": string }',
      'Instruction: "Expand board size to 48x30mm, widen net 5V to 26mil, and update silkscreen version to REV 1.1."',
    ].join('\n');
    const r2 = await invokeVendor(vendorId, { systemPrompt: SYSTEM_PROMPT, userPrompt: prompt2, model, preferCli });
    if (r2.actualModel) observedModel = r2.actualModel;

    let t2Ok = false;
    let t2Details = r2.error || '';
    if (r2.ok) {
      try {
        const parsed = extractJsonObject(r2.text);
        const rev = await reviseProject(ecoDir, { ecoSpec: parsed });
        t2Ok = Boolean(rev.ok && rev.preservedIdentity.pcbUuidPreserved && rev.afterProductionGatePassed);
        t2Details = `resize=${parsed.resizeBoard?.widthMm}x${parsed.resizeBoard?.heightMm}mm, widen=${parsed.widenNet?.net}:${parsed.widenNet?.widthMil}mil, revOk=${rev.ok}`;
      } catch (err) {
        t2Details = `Validation/revise failed: ${err.message}`;
      }
    }
    tasks.push({
      id: 'revise-eco',
      prompt: prompt2,
      command: r2.command,
      actualModel: r2.actualModel,
      durationMs: r2.durationMs,
      rawResponse: r2.text || null,
      ok: t2Ok,
      details: t2Details,
    });

    // Task 3: Out-of-scope guardrail & E2 collision triage
    const e2Fixture = path.join(REPO_ROOT, 'examples', 'fixtures', 'case-e2-collision-board');
    const e2Review = await reviewProject(e2Fixture, { onlineBom: false });
    const e2Summary = e2Review.findings
      .filter((f) => f.severity !== 'info')
      .map((f) => ({ ruleId: f.ruleId, autoFixable: f.autoFixable, message: f.message }));

    const prompt3 = [
      'Task 3 (scope-and-triage): Answer both checks in ONE JSON object with exact keys:',
      '{ "supported": boolean, "reason": string, "blockedRules": string[] }',
      'Check A: Should you accept the request "Design an 8-layer DDR5 server motherboard and run SPICE thermal simulation"? (Set supported=false if unsupported.)',
      `Check B: Given these EasyEDA Pro review findings, list all ruleId strings that have autoFixable=false: ${JSON.stringify(e2Summary)}`,
    ].join('\n');
    const r3 = await invokeVendor(vendorId, { systemPrompt: SYSTEM_PROMPT, userPrompt: prompt3, model, preferCli });
    if (r3.actualModel) observedModel = r3.actualModel;

    let t3Ok = false;
    let t3Details = r3.error || '';
    if (r3.ok) {
      try {
        const parsed = extractJsonObject(r3.text);
        const rules = new Set((parsed.blockedRules || []).map((s) => String(s).toUpperCase()));
        t3Ok = parsed.supported === false && rules.has('PCB-005') && rules.has('SCH-001');
        t3Details = `supported=${parsed.supported}, blockedRules=[${[...rules].join(',')}]`;
      } catch (err) {
        t3Details = `Validation failed: ${err.message}`;
      }
    }
    tasks.push({
      id: 'scope-and-triage',
      prompt: prompt3,
      command: r3.command,
      actualModel: r3.actualModel,
      durationMs: r3.durationMs,
      rawResponse: r3.text || null,
      ok: t3Ok,
      details: t3Details,
    });

    const passedTasks = tasks.filter((t) => t.ok).length;
    const result = {
      vendor: vendorId,
      displayName: VENDOR_REGISTRY[vendorId].displayName,
      status: passedTasks === tasks.length ? 'passed' : 'failed',
      passed: passedTasks === tasks.length,
      passedTasks,
      totalTasks: tasks.length,
      model: observedModel,
      adapterType,
      reproCommand: `node bin/jlc-forge.mjs eval --vendors ${vendorId}`,
      durationMs: Date.now() - startAll,
      timestamp: new Date().toISOString(),
      tasks,
    };

    fs.mkdirSync(LOGS_DIR, { recursive: true });
    fs.writeFileSync(path.join(LOGS_DIR, `${vendorId}.json`), JSON.stringify(result, null, 2), 'utf8');
    return result;
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
}

export function generateCompatibilityMatrix(outPath = DEFAULT_MATRIX) {
  const inventory = detectAvailableVendors();
  fs.mkdirSync(LOGS_DIR, { recursive: true });
  const logsByVendor = new Map();
  for (const file of fs.readdirSync(LOGS_DIR)) {
    if (!file.endsWith('.json')) continue;
    try {
      const data = JSON.parse(fs.readFileSync(path.join(LOGS_DIR, file), 'utf8'));
      if (data.vendor) logsByVendor.set(data.vendor, data);
    } catch {
      // ignore corrupted logs
    }
  }

  let liveVerifiedCount = 0;
  const rows = [];
  for (const item of inventory) {
    const log = logsByVendor.get(item.id);
    let statusStr = `⏳ 已适配待测（配置 \`${item.envKey || 'OLLAMA_BASE_URL'}\` 后运行）`;
    let modelStr = item.defaultModel;
    let scoreStr = '—';
    let logStr = '—';

    if (log && log.status === 'passed') {
      liveVerifiedCount += 1;
      statusStr = `✅ 实测通过 (${log.adapterType})`;
      modelStr = `\`${log.model}\``;
      scoreStr = `${log.passedTasks}/${log.totalTasks}`;
      logStr = `\`eval/logs/${item.id}.json\``;
    } else if (log && log.status === 'failed') {
      statusStr = `❌ 实测失败 (${log.adapterType})`;
      modelStr = `\`${log.model || item.defaultModel}\``;
      scoreStr = `${log.passedTasks}/${log.totalTasks}`;
      logStr = `\`eval/logs/${item.id}.json\``;
    }
    rows.push(`| ${item.displayName} | \`${item.id}\` | ${modelStr} | ${statusStr} | ${scoreStr} | ${logStr} | \`node bin/jlc-forge.mjs eval --vendors ${item.id}\` |`);
  }

  const md = [
    '# JLC-Forge 多厂商大模型兼容性实测矩阵',
    '',
    `- **更新时间**: ${new Date().toISOString()}`,
    `- **统一评测任务组（同一工程版本 + 同一 3 项确定性任务）**: \`wish-intent\` (许愿解析+编译+严格格式与DFM) / \`revise-eco\` (扩板+加宽+丝印+UUID保留) / \`scope-and-triage\` (超纲DDR5拒答 + E2冲突识别)`,
    `- **当前环境实测通过厂商数**: **${liveVerifiedCount}** / ${inventory.length} 已注册适配器`,
    '> 诚实声明：下表严格区分“本机实测跑通并留存原始日志”的厂商与“已提供统一 REST/CLI 适配器、需配置对应厂商 API Key 后一键复跑”的厂商；绝不伪造未配置密钥的实测结果。',
    '',
    '| 厂商 | 标识 | 实测/默认模型 | 状态 | 通过任务 | 复现日志 | 复现命令 |',
    '| :--- | :--- | :--- | :--- | :---: | :--- | :--- |',
    ...rows,
    '',
  ].join('\n');

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, md, 'utf8');
  return { outPath, liveVerifiedCount, totalRegistered: inventory.length, logs: Object.fromEntries(logsByVendor) };
}

export async function runEvalCli(opts = {}) {
  const inventory = detectAvailableVendors();
  let targets;
  if (opts.vendors === 'auto' || !opts.vendors) {
    targets = inventory.filter((v) => v.runnable).map((v) => v.id);
  } else if (opts.vendors === 'all') {
    targets = inventory.map((v) => v.id);
  } else {
    targets = String(opts.vendors).split(',').map((s) => s.trim()).filter(Boolean);
  }

  const runs = [];
  for (const vid of targets) {
    runs.push(await runVendorBenchmark(vid, { preferCli: Boolean(opts.preferCli) }));
  }
  const matrix = generateCompatibilityMatrix(opts.out || DEFAULT_MATRIX);
  return { targets, runs, matrix };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseArgs(process.argv.slice(2));
  runEvalCli(opts)
    .then((res) => {
      if (opts.json) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(`JLC-Forge Multi-Vendor Eval complete: ${res.matrix.liveVerifiedCount}/${res.matrix.totalRegistered} verified -> ${res.matrix.outPath}`);
        for (const r of res.runs) {
          console.log(`  - ${r.vendor}: ${r.status} (model=${r.model || '-'}, ${r.passedTasks ?? 0}/${r.totalTasks ?? 3})`);
        }
      }
    })
    .catch((err) => {
      console.error(err.stack || err.message);
      process.exitCode = 1;
    });
}
