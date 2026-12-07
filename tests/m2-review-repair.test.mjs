import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  appendRecordsToMainDoc,
  formatRecord,
  hex16,
  transactionalModifyProject,
  upgradeLegacySchemaDefaults,
} from '../src/eprj3/writer.mjs';
import { parseEprj3Project, parseLogText } from '../src/eprj3/parser.mjs';
import { detectClient } from '../src/cli/lceda-cli.mjs';
import { reviewProject } from '../src/review/engine.mjs';
import { repairProject } from '../src/fixer/repair.mjs';
import { auditProjectBom } from '../src/bom/jlc-smt.mjs';

const BLINK_DIR = 'C:/Users/70688/.gemini/config/plugins/codex-shared/skills/easyeda-eprj3/examples/blink';

function makeTempProjectCopy() {
  const base = process.platform === 'win32' && fs.existsSync('D:\\') ? 'D:\\CodexData\\tmp' : os.tmpdir();
  fs.mkdirSync(base, { recursive: true });
  const dir = path.join(base, `jlc-forge-test-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`);
  fs.cpSync(BLINK_DIR, dir, { recursive: true });
  return dir;
}

test('transactionalModifyProject rolls back automatically when format validate fails', async (t) => {
  if (!fs.existsSync(BLINK_DIR) || !detectClient().found) {
    t.skip('blink sample or lceda-pro missing');
    return;
  }
  const tmpDir = makeTempProjectCopy();
  try {
    const pcbPath = path.join(tmpDir, 'pcb', 'PCB1.epcb2');
    const beforeContent = fs.readFileSync(pcbPath, 'utf8');

    await assert.rejects(
      () =>
        transactionalModifyProject(tmpDir, async () => {
          // Inject invalid REGION with width: 0 (violates schema/decoder or missing required fields)
          appendRecordsToMainDoc(pcbPath, ({ nextTicket }) => [
            formatRecord({ type: 'REGION', ticket: nextTicket(), id: hex16() }, { layerId: 1 }),
          ]);
          return { modifiedFiles: [pcbPath] };
        }),
      /Transaction rolled back/,
    );

    const afterContent = fs.readFileSync(pcbPath, 'utf8');
    assert.equal(afterContent, beforeContent);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('reviewProject and repairProject detect and auto-repair 6 defect classes cleanly', async (t) => {
  if (!fs.existsSync(BLINK_DIR) || !detectClient().found) {
    t.skip('blink sample or lceda-pro missing');
    return;
  }
  const tmpDir = makeTempProjectCopy();
  try {
    const schPath = path.join(tmpDir, 'sch', 'Schematic1', 'P1.esch2');
    const pcbPath = path.join(tmpDir, 'pcb', 'PCB1.epcb2');

    // Upgrade blink legacy schema defaults first so baseline is clean except injected defects
    upgradeLegacySchemaDefaults(schPath);
    upgradeLegacySchemaDefaults(pcbPath);

    // Inject:
    // 1) 90° right-angle corner on SIG (two 10mil tracks meeting at (1500, 1500))
    // 2) <4 mil micro-segment attached to SIG
    // 3) Mid-branch width jump on NET_JUMP (10 mil -> 22 mil at (2000, 1800))
    // 4) Undersized VCC power track (6 mil < 20 mil)
    // 5) Rename R1 -> R? on schematic & PCB
    // 6) Typo net GNDD on WIRE in schematic
    const schRaw = fs.readFileSync(schPath, 'utf8');
    const schParsed = parseLogText(schRaw);
    const schMain = schParsed.docs[schParsed.docs.length - 1];
    let r1CompId = null;
    for (const a of schMain.atoms.values()) {
      if (a.type === 'ATTR' && a.data?.key === 'Designator' && a.data?.value === 'R1') {
        r1CompId = a.id;
        break;
      }
    }
    appendRecordsToMainDoc(schPath, ({ nextTicket }) => {
      const out = [];
      if (r1CompId) {
        const attr = Array.from(schMain.atoms.values()).find((x) => x.id === r1CompId);
        out.push(formatRecord({ type: 'ATTR', ticket: nextTicket(), id: attr.id }, { ...attr.data, value: 'R?' }));
      }
      const wId = hex16();
      out.push(formatRecord({ type: 'WIRE', ticket: nextTicket(), id: wId }, { zIndex: 200 }));
      out.push(
        formatRecord(
          { type: 'LINE', ticket: nextTicket(), id: hex16() },
          {
            fillColor: null,
            fillStyle: null,
            strokeColor: null,
            strokeStyle: null,
            strokeWidth: null,
            startX: 580,
            startY: -500,
            endX: 640,
            endY: -500,
            lineGroup: wId,
          },
        ),
      );
      out.push(
        formatRecord(
          { type: 'ATTR', ticket: nextTicket(), id: hex16() },
          {
            x: 610,
            y: -500,
            rotation: 0,
            color: null,
            fontFamily: null,
            fontSize: null,
            fontWeight: null,
            italic: null,
            underline: null,
            align: null,
            value: 'GNDD',
            keyVisible: false,
            valueVisible: true,
            key: 'NET',
            fillColor: null,
            parentId: wId,
            zIndex: 7,
          },
        ),
      );
      return out;
    });

    const pcbParsed = parseLogText(fs.readFileSync(pcbPath, 'utf8'));
    const pcbMain = pcbParsed.docs[pcbParsed.docs.length - 1];
    let pcbR1Attr = null;
    let pcbL1Comp = null;
    for (const a of pcbMain.atoms.values()) {
      if (a.type === 'ATTR' && a.data?.key === 'Designator' && a.data?.value === 'R1') pcbR1Attr = a;
      if (a.type === 'ATTR' && a.data?.key === 'Designator' && a.data?.value === 'L1') pcbL1Comp = a;
    }

    appendRecordsToMainDoc(pcbPath, ({ nextTicket }) => {
      const out = [];
      if (pcbR1Attr) {
        out.push(formatRecord({ type: 'ATTR', ticket: nextTicket(), id: pcbR1Attr.id }, { ...pcbR1Attr.data, value: 'R?' }));
      }
      // Pretend L1 is a crystal Y1 to test XTAL-001 detection + NO_POURS auto-repair
      if (pcbL1Comp) {
        out.push(formatRecord({ type: 'ATTR', ticket: nextTicket(), id: pcbL1Comp.id }, { ...pcbL1Comp.data, value: 'Y1' }));
      }
      // 90 deg corner on SIG
      out.push(
        formatRecord(
          { type: 'LINE', ticket: nextTicket(), id: hex16() },
          { partitionId: '', groupId: 0, netName: 'SIG', layerId: 1, startX: 1500, startY: 1500, endX: 1700, endY: 1500, width: 10, locked: false, zIndex: -1 },
        ),
      );
      out.push(
        formatRecord(
          { type: 'LINE', ticket: nextTicket(), id: hex16() },
          { partitionId: '', groupId: 0, netName: 'SIG', layerId: 1, startX: 1700, startY: 1500, endX: 1700, endY: 1700, width: 10, locked: false, zIndex: -1 },
        ),
      );
      // Micro-segment (2 mil)
      out.push(
        formatRecord(
          { type: 'LINE', ticket: nextTicket(), id: hex16() },
          { partitionId: '', groupId: 0, netName: 'SIG', layerId: 1, startX: 1700, startY: 1700, endX: 1702, endY: 1700, width: 10, locked: false, zIndex: -1 },
        ),
      );
      // Mid-branch width jump
      out.push(
        formatRecord(
          { type: 'LINE', ticket: nextTicket(), id: hex16() },
          { partitionId: '', groupId: 0, netName: 'NET_JUMP', layerId: 1, startX: 2000, startY: 1800, endX: 2200, endY: 1800, width: 10, locked: false, zIndex: -1 },
        ),
      );
      out.push(
        formatRecord(
          { type: 'LINE', ticket: nextTicket(), id: hex16() },
          { partitionId: '', groupId: 0, netName: 'NET_JUMP', layerId: 1, startX: 2200, startY: 1800, endX: 2350, endY: 1950, width: 22, locked: false, zIndex: -1 },
        ),
      );
      // Undersized VCC track
      out.push(
        formatRecord(
          { type: 'LINE', ticket: nextTicket(), id: hex16() },
          { partitionId: '', groupId: 0, netName: 'VCC', layerId: 1, startX: 480, startY: 400, endX: 480, endY: 500, width: 6, locked: false, zIndex: -1 },
        ),
      );
      return out;
    });

    const before = await reviewProject(tmpDir, { onlineBom: false });
    const ruleIds = new Set(before.findings.map((f) => f.ruleId));
    assert.ok(ruleIds.has('PCB-001'), 'detects micro-segment');
    assert.ok(ruleIds.has('PCB-002'), 'detects 90-deg corner');
    assert.ok(ruleIds.has('PCB-003'), 'detects mid-branch width jump');
    assert.ok(ruleIds.has('PWR-001'), 'detects undersized power track');
    assert.ok(ruleIds.has('XTAL-001'), 'detects crystal missing NO_POURS');
    assert.ok(ruleIds.has('SCH-002'), 'detects GNDD net typo');
    assert.ok(ruleIds.has('SCH-003'), 'detects unassigned R? designator');

    const repaired = await repairProject(tmpDir, { onlineBom: false, strictFormat: true });
    assert.ok(repaired.actionsApplied >= 6);
    assert.equal(repaired.after.pcbMetrics.microSegmentCount, 0);
    assert.equal(repaired.after.pcbMetrics.rightAngleCount, 0);
    assert.equal(repaired.after.pcbMetrics.widthJumpCount, 0);
    assert.equal(repaired.after.pcbMetrics.powerBottleneckCount, 0);
    assert.equal(repaired.after.pcbMetrics.missingXtalKeepoutCount, 0);
    assert.equal(
      repaired.after.findings.filter(
        (f) =>
          ['PCB-001', 'PCB-002', 'PCB-003', 'PWR-001', 'XTAL-001', 'SCH-003', 'FMT-001'].includes(f.ruleId)
          || (f.ruleId === 'SCH-002' && f.autoFixable),
      ).length,
      0,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('reviewProject detects non-auto-fixable collision/RCL routing and BOM placeholder degrades cleanly offline', async (t) => {
  if (!fs.existsSync(BLINK_DIR)) {
    t.skip('blink sample missing');
    return;
  }
  const tmpDir = makeTempProjectCopy();
  try {
    const pcbPath = path.join(tmpDir, 'pcb', 'PCB1.epcb2');
    const pcbParsed = parseLogText(fs.readFileSync(pcbPath, 'utf8'));
    const pcbMain = pcbParsed.docs[pcbParsed.docs.length - 1];
    const c1 = Array.from(pcbMain.atoms.values()).find((a) => a.type === 'COMPONENT' && JSON.stringify(a.data).includes('ab0ed7302fa61012'));

    appendRecordsToMainDoc(pcbPath, ({ nextTicket }) => {
      const out = [];
      // Move C1 right on top of R1 at (500, 400) -> mechanical collision PCB-005
      if (c1) {
        out.push(formatRecord({ type: 'COMPONENT', ticket: nextTicket(), id: c1.id }, { ...c1.data, x: 500, y: 400 }));
      }
      // Track crossing right under R2 (1100, 700) on layer 1 -> PCB-004
      out.push(
        formatRecord(
          { type: 'LINE', ticket: nextTicket(), id: hex16() },
          { partitionId: '', groupId: 0, netName: 'CROSS_NET', layerId: 1, startX: 1100, startY: 650, endX: 1100, endY: 750, width: 8, locked: false, zIndex: -1 },
        ),
      );
      return out;
    });

    const report = await reviewProject(tmpDir, { onlineBom: false, lenientFormat: true });
    const pcb005 = report.findings.find((f) => f.ruleId === 'PCB-005');
    const pcb004 = report.findings.find((f) => f.ruleId === 'PCB-004');
    assert.ok(pcb005, 'detects same-side component collision');
    assert.equal(pcb005.autoFixable, false, 'collision is blocked from blind auto-repair');
    assert.ok(pcb004, 'detects RCL under-body top-layer trace');

    // Placeholder LCSC BOM audit offline test
    const fakeProj = parseEprj3Project(tmpDir);
    fakeProj.pcbs[0].components[0].lcscPart = 'C990001234';
    const bom = await auditProjectBom(fakeProj, { online: false });
    assert.equal(bom.onlineChecked, false);
    assert.ok(bom.findings.some((f) => f.message.includes('C990001234')));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
