import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  VENDOR_REGISTRY,
  detectAvailableVendors,
  extractJsonObject,
  invokeVendor,
} from '../src/agent/llm-runner.mjs';
import { runAllBenchmarkCases } from '../examples/run-all-cases.mjs';
import { reviewProject } from '../src/review/engine.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const TEST_CASES_DIR = fs.existsSync('D:\\')
  ? 'D:\\CodexData\\tmp\\jlc-forge-test-m4-cases'
  : '/tmp/jlc-forge-test-m4-cases';

after(() => {
  fs.rmSync(TEST_CASES_DIR, { recursive: true, force: true });
});

describe('M4 Standalone 6-Case Benchmarks & Multi-Vendor Eval Adapter', () => {
  it('commits valid E1, E2, E3 fixtures and passes all 6 benchmark cases end-to-end', async () => {
    for (const fixtureName of [
      'case-e1-defective-board',
      'case-e2-collision-board',
      'case-e3-placeholder-board',
    ]) {
      const fDir = path.join(REPO_ROOT, 'examples', 'fixtures', fixtureName);
      assert.ok(fs.existsSync(fDir), `Missing fixture: ${fixtureName}`);
    }

    const e3Rev = await reviewProject(
      path.join(REPO_ROOT, 'examples', 'fixtures', 'case-e3-placeholder-board'),
      { onlineBom: false },
    );
    assert.ok(e3Rev.findings.some((f) => f.ruleId === 'BOM-001'));

    const summary = await runAllBenchmarkCases({ outDir: TEST_CASES_DIR, onlineBom: false });
    assert.equal(summary.totalCases, 6);
    assert.equal(summary.passedCases, 6);
    assert.equal(summary.allPassed, true);
  });

  it('registers all 10 contest vendors + Ollama and parses JSON responses reliably', async () => {
    const expectedIds = [
      'openai', 'anthropic', 'deepseek', 'google', 'qwen',
      'zhipu', 'kimi', 'doubao', 'minimax', 'hunyuan', 'ollama',
    ];
    for (const id of expectedIds) {
      assert.ok(VENDOR_REGISTRY[id], `Vendor ${id} must be registered`);
    }

    const inventory = detectAvailableVendors();
    assert.equal(inventory.length, expectedIds.length);

    const parsedFenced = extractJsonObject('```json\n{"domain":"typec-ldo-power","widthMm":40}\n```');
    assert.equal(parsedFenced.domain, 'typec-ldo-power');

    // Verify graceful unconfigured handling without throwing
    const savedKey = process.env.HUNYUAN_API_KEY;
    delete process.env.HUNYUAN_API_KEY;
    try {
      const unconf = await invokeVendor('hunyuan', { systemPrompt: 'sys', userPrompt: 'hi' });
      assert.equal(unconf.ok, false);
      assert.equal(unconf.skipped, true);
    } finally {
      if (savedKey !== undefined) process.env.HUNYUAN_API_KEY = savedKey;
    }
  });
});
