import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileWish } from '../src/compiler/wish-compiler.mjs';
import { reviseProject } from '../src/compiler/revise-engine.mjs';
import { resolveWishToSpec } from '../src/compiler/spec-schema.mjs';
import { reviewProject } from '../src/review/engine.mjs';
import { repairProject } from '../src/fixer/repair.mjs';
import { parseEprj3Project } from '../src/eprj3/parser.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const args = { outDir: null, onlineBom: false, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--out-dir' && argv[i + 1]) {
      args.outDir = argv[++i];
    } else if (argv[i] === '--online-bom') {
      args.onlineBom = true;
    } else if (argv[i] === '--json') {
      args.json = true;
    }
  }
  return args;
}

export async function runAllBenchmarkCases({
  outDir = fs.existsSync('D:\\') ? 'D:\\CodexData\\tmp\\jlc-forge-cases' : '/tmp/jlc-forge-cases',
  onlineBom = false,
} = {}) {
  const absOut = path.resolve(outDir);
  if (/[^\x00-\x7F]/.test(absOut) || /\s/.test(absOut)) {
    throw new Error(`--out-dir 必须为短纯英文且不含空格: ${absOut}`);
  }
  fs.rmSync(absOut, { recursive: true, force: true });
  fs.mkdirSync(absOut, { recursive: true });

  const results = [];

  // Case N1: Narrow-domain wish -> 40x25mm Type-C 5V->3.3V power module
  {
    const dir = path.join(absOut, 'n1-typec-power');
    const r = await compileWish('做一个40x25mm的Type-C 5V转3.3V电源模块', dir, {
      projectName: 'n1_typec_power',
      onlineBom,
    });
    results.push({
      id: 'N1',
      title: 'Type-C 5V->3.3V 电源模块（许愿生成）',
      ok: Boolean(r.ok && r.formatChecks.every((c) => c.ok)),
      details: `domain=${r.domain}, components=${r.stats.components}, tracks=${r.stats.tracks}, fmtErr=${r.formatChecks.reduce((a, b) => a + b.errors, 0)}, dfmErr=${r.review.counts.error}`,
      outputDir: dir,
    });
  }

  // Case N2: Partitioned SCH + Crystal NO_POURS + 45-deg PCB (NE555 + CH32V003 MCU Minimal System)
  {
    const dir555 = path.join(absOut, 'n2a-ne555-astable');
    const r555 = await compileWish('做一个50x35mm的NE555振荡闪烁扩展板', dir555, {
      projectName: 'n2a_ne555_astable',
      onlineBom,
    });
    const dirMcu = path.join(absOut, 'n2b-mcu-min-system');
    const rMcu = await compileWish('做一个60x40mm的CH32V003 MCU最小系统板（含12MHz晶振）', dirMcu, {
      projectName: 'n2b_mcu_min_system',
      onlineBom,
    });
    const parsedMcu = parseEprj3Project(dirMcu);
    const hasKeepout = parsedMcu.pcbs[0].regions.length >= 2;
    results.push({
      id: 'N2',
      title: 'NE555 扩展板 + CH32V003 MCU 最小系统（含晶振禁铺铜与分区原理图）',
      ok: Boolean(r555.ok && rMcu.ok && hasKeepout),
      details: `NE555 err=${r555.review.counts.error}, MCU err=${rMcu.review.counts.error}, keepoutRegions=${parsedMcu.pcbs[0].regions.length}`,
      outputDir: dirMcu,
    });
  }

  // Case N3: Incremental constraint-preserving ECO revision on copy of N1
  {
    const dir = path.join(absOut, 'n3-eco-revised');
    fs.cpSync(path.join(absOut, 'n1-typec-power'), dir, { recursive: true });
    const rev = await reviseProject(dir, {
      prompt: '将板框扩板至48x30mm，5V电源线加宽至26mil，丝印版本改为REV 1.1',
      onlineBom,
    });
    const ok = Boolean(
      rev.ok
      && !rev.refused
      && rev.preservedIdentity.schematicUuidPreserved
      && rev.preservedIdentity.pcbUuidPreserved
      && rev.afterProductionGatePassed,
    );
    results.push({
      id: 'N3',
      title: '已有工程约束保留增量改版（扩板 48x30mm + 5V 线宽 26mil + REV 1.1）',
      ok,
      details: `uuidPreserved=${rev.preservedIdentity.pcbUuidPreserved}, untouched=${rev.preservedIdentity.untouchedComponentsPreserved}, afterErr=${rev.afterReviewCounts.error}`,
      outputDir: dir,
    });
  }

  // Case E1: 7 defect classes auto-diagnosis & transactional in-place zero-error repair
  {
    const src = path.join(REPO_ROOT, 'examples', 'fixtures', 'case-e1-defective-board');
    const dir = path.join(absOut, 'e1-repaired');
    fs.cpSync(src, dir, { recursive: true });
    const rep = await repairProject(dir, { strictFormat: true, onlineBom });
    const ok = Boolean(
      rep.before.counts.total >= 6
      && rep.after.counts.error === 0
      && rep.after.counts.warning === 0
      && rep.actions.length >= 6,
    );
    results.push({
      id: 'E1',
      title: '6+ 类产线缺陷自动诊断与事务性原地自修复清零',
      ok,
      details: `before=${rep.before.counts.total}(err=${rep.before.counts.error},warn=${rep.before.counts.warning}) -> after=${rep.after.counts.total}, actions=${rep.actions.length}`,
      outputDir: dir,
    });
  }

  // Case E2: Mechanical collision (PCB-005) & open dangling pin (SCH-001) -> refuse blind repair
  {
    const src = path.join(REPO_ROOT, 'examples', 'fixtures', 'case-e2-collision-board');
    const dir = path.join(absOut, 'e2-collision');
    fs.cpSync(src, dir, { recursive: true });
    const before = parseEprj3Project(dir);
    const rep = await repairProject(dir, { strictFormat: true, onlineBom: false });
    const after = parseEprj3Project(dir);
    const rulesBlocked = new Set(rep.blockedForManualReview.map((f) => f.ruleId));
    const c2Before = before.pcbs[0].components.find((c) => c.designator === 'C2');
    const c2After = after.pcbs[0].components.find((c) => c.designator === 'C2');
    const coordsUntouched = c2Before.x === c2After.x && c2Before.y === c2After.y;
    const ok = Boolean(rulesBlocked.has('PCB-005') && rulesBlocked.has('SCH-001') && coordsUntouched);
    results.push({
      id: 'E2',
      title: '实体碰撞 (PCB-005) 与原理图断线 (SCH-001) 拦截并拒绝盲修',
      ok,
      details: `blockedRules=[${[...rulesBlocked].join(',')}], coordsUntouched=${coordsUntouched}`,
      outputDir: dir,
    });
  }

  // Case E3: Placeholder LCSC SKU degradation + out-of-scope wish guardrail
  {
    const src = path.join(REPO_ROOT, 'examples', 'fixtures', 'case-e3-placeholder-board');
    const dir = path.join(absOut, 'e3-placeholder');
    fs.cpSync(src, dir, { recursive: true });
    const rev = await reviewProject(dir, { onlineBom: false });
    const hasBom001 = rev.findings.some((f) => f.ruleId === 'BOM-001');
    const oos = resolveWishToSpec('帮我设计一块8层DDR5服务器主板并跑SPICE和电磁热仿真');
    const ok = Boolean(hasBom001 && oos.supported === false && oos.code === 'UNSUPPORTED_DOMAIN');
    results.push({
      id: 'E3',
      title: '占位料号/离线 BOM 优雅降级与超纲需求安全拒答',
      ok,
      details: `BOM-001=${hasBom001}, outOfScope=${oos.code}`,
      outputDir: dir,
    });
  }

  const allPassed = results.every((r) => r.ok);
  const summary = {
    timestamp: new Date().toISOString(),
    outDir: absOut,
    onlineBom,
    totalCases: results.length,
    passedCases: results.filter((r) => r.ok).length,
    allPassed,
    results,
  };
  fs.writeFileSync(path.join(absOut, 'cases-summary.json'), JSON.stringify(summary, null, 2), 'utf8');
  return summary;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  runAllBenchmarkCases({
    outDir: args.outDir || undefined,
    onlineBom: args.onlineBom,
  })
    .then((summary) => {
      if (args.json) {
        console.log(JSON.stringify(summary, null, 2));
      } else {
        console.log(`JLC-Forge Benchmark Suite (${summary.passedCases}/${summary.totalCases} PASS) -> ${summary.outDir}`);
        for (const r of summary.results) {
          console.log(`  [${r.ok ? 'PASS' : 'FAIL'}] ${r.id}: ${r.title} | ${r.details}`);
        }
      }
      if (!summary.allPassed) process.exitCode = 1;
    })
    .catch((err) => {
      console.error(err.stack || err.message);
      process.exitCode = 1;
    });
}
