import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { formatValidate } from '../src/cli/lceda-cli.mjs';
import { parseEprj3Project } from '../src/eprj3/parser.mjs';
import { resolveWishToSpec } from '../src/compiler/spec-schema.mjs';
import { compileWish } from '../src/compiler/wish-compiler.mjs';
import { reviseProject } from '../src/compiler/revise-engine.mjs';

const TEST_ROOT = fs.existsSync('D:\\')
  ? 'D:\\CodexData\\tmp\\jlc-forge-test-m3'
  : path.join('/tmp', 'jlc-forge-test-m3');

after(() => {
  fs.rmSync(TEST_ROOT, { recursive: true, force: true });
});

describe('M3 Wish-to-PCB Compiler & Incremental ECO Engine', () => {
  it('compiles all 4 narrow-domain wishes to valid .eprj3 with 0 strict format errors and 0 DFM errors', async () => {
    fs.rmSync(TEST_ROOT, { recursive: true, force: true });
    fs.mkdirSync(TEST_ROOT, { recursive: true });

    const cases = [
      { domain: 'typec-ldo-power', prompt: '做一个40x25mm的Type-C 5V转3.3V电源板' },
      { domain: 'ne555-astable', prompt: '做一个50x35mm的NE555振荡闪烁扩展板' },
      { domain: 'i2c-sensor-hub', prompt: '做一个50x35mm的I2C传感器双接口扩展板' },
      { domain: 'mcu-min-system', prompt: '做一个60x40mm的CH32V003 MCU最小系统板' },
    ];

    for (const c of cases) {
      const outDir = path.join(TEST_ROOT, c.domain);
      const res = await compileWish(c.prompt, outDir);
      assert.equal(res.supported, true);
      assert.equal(res.domain, c.domain);
      assert.equal(res.ok, true, `${c.domain} compile should pass all gates`);
      assert.equal(res.review.counts.error, 0);
      assert.equal(res.review.counts.warning, 0);

      for (const chk of res.formatChecks) {
        assert.equal(chk.ok, true, `${c.domain} ${chk.file} must pass strict format validate`);
        assert.equal(chk.errors, 0);
      }

      const parsed = parseEprj3Project(outDir);
      assert.equal(parsed.schematics[0].unconnectedPins.length, 0);
      if (c.domain === 'mcu-min-system') {
        assert.ok(parsed.pcbs[0].regions.length >= 2, 'MCU board must emit Layer 1 & 2 crystal NO_POURS keepouts');
      }
    }
  });

  it('explicitly refuses out-of-scope wishes instead of fabricating invalid hardware', () => {
    const res = resolveWishToSpec('帮我设计一块8层DDR5服务器主板并运行SPICE和电磁热仿真');
    assert.equal(res.supported, false);
    assert.equal(res.code, 'UNSUPPORTED_DOMAIN');
    assert.ok(Array.isArray(res.supportedDomains) && res.supportedDomains.length === 4);
  });

  it('performs constraint-preserving incremental ECO revision (resize + widen power net + REV label) and refuses unsafe shrink', async () => {
    const workDir = path.join(TEST_ROOT, 'typec-eco');
    fs.rmSync(workDir, { recursive: true, force: true });
    await compileWish('做一个40x25mm的Type-C 5V转3.3V电源板', workDir);

    const beforeParsed = parseEprj3Project(workDir);
    const revRes = await reviseProject(workDir, {
      prompt: '将板框扩板至48x30mm，5V电源线加宽至26mil，丝印版本改为REV 1.1',
    });

    assert.equal(revRes.ok, true);
    assert.equal(revRes.refused, false);
    assert.equal(revRes.preservedIdentity.projectNameMatch, true);
    assert.equal(revRes.preservedIdentity.schematicUuidPreserved, true);
    assert.equal(revRes.preservedIdentity.pcbUuidPreserved, true);
    assert.equal(revRes.preservedIdentity.untouchedComponentsPreserved, `${beforeParsed.pcbs[0].components.length}/${beforeParsed.pcbs[0].components.length}`);
    assert.equal(revRes.afterProductionGatePassed, true);

    const afterParsed = parseEprj3Project(workDir);
    assert.ok(afterParsed.pcbs[0].boardOutline.width > beforeParsed.pcbs[0].boardOutline.width);
    const v5Tracks = afterParsed.pcbs[0].tracks.filter((t) => t.net === '5V');
    assert.ok(v5Tracks.every((t) => t.width === 26));

    const strictPcb = formatValidate(afterParsed.pcbs[0].filePath, { lenient: false });
    assert.equal(strictPcb.ok, true);

    // Unsafe shrink refusal leaves project untouched
    const shrinkRes = await reviseProject(workDir, {
      ecoSpec: { resizeBoard: { widthMm: 10, heightMm: 10 } },
    });
    assert.equal(shrinkRes.ok, false);
    assert.equal(shrinkRes.refused, true);
    assert.equal(shrinkRes.code, 'UNSAFE_RESIZE');

    // Unsafe net over-widen refusal protects fine-pitch clearance
    const widenRes = await reviseProject(workDir, {
      ecoSpec: { widenNet: { net: '5V', widthMil: 60 } },
    });
    assert.equal(widenRes.ok, false);
    assert.equal(widenRes.refused, true);
    assert.equal(widenRes.code, 'UNSAFE_WIDEN_NET');
  });
});
