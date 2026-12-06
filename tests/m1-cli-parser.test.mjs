import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseLogText, parseEprj3Project } from '../src/eprj3/parser.mjs';
import { detectClient, formatValidate } from '../src/cli/lceda-cli.mjs';

const BLINK_DIR = 'C:/Users/70688/.gemini/config/plugins/codex-shared/skills/easyeda-eprj3/examples/blink';

test('parseLogText resolves V3 eventual consistency, deletions, and multi-DOCHEAD segmentation', () => {
  const sample = [
    '{"type":"DOCHEAD"}||{"docType":"SYMBOL","uuid":"sym-1","client":"c1"}|',
    '{"type":"META","ticket":1,"id":"META"}||{"title":"RES"}|',
    '{"type":"PIN","ticket":2,"id":"p1"}||{"x":-20,"y":0}|',
    '{"type":"PIN","ticket":5,"id":"p1"}||{"x":-30,"y":0}|',
    '{"type":"PIN","ticket":3,"id":"p1"}||{"x":-99,"y":0}|',
    '{"type":"PIN","ticket":4,"id":"p2"}||{"x":20,"y":0}|',
    '{"type":"PIN","ticket":6,"id":"p2"}|||',
    '{"type":"DOCHEAD"}||{"docType":"PCB","uuid":"pcb-1","client":"c1"}|',
    '{"type":"LINE","ticket":1,"id":"t1"}||{"netName":"GND","width":10}|',
    '{"type":"LINE","ticket":2,"id":"t1"}||""|',
    '{"type":"VIA","ticket":3,"id":"v1"}||{"netName":"GND","centerX":100,"centerY":200}|',
  ].join('\n');

  const { docs } = parseLogText(sample);
  assert.equal(docs.length, 2);

  const symDoc = docs[0];
  assert.equal(symDoc.docType, 'SYMBOL');
  assert.equal(symDoc.uuid, 'sym-1');
  assert.equal(symDoc.meta.title, 'RES');
  assert.equal(symDoc.deletedCount, 1);
  assert.equal(symDoc.atoms.get('PIN\u0000p1').data.x, -30);
  assert.equal(symDoc.atoms.has('PIN\u0000p2'), false);

  const pcbDoc = docs[1];
  assert.equal(pcbDoc.docType, 'PCB');
  assert.equal(pcbDoc.deletedCount, 1);
  assert.equal(pcbDoc.atoms.has('LINE\u0000t1'), false);
  assert.equal(pcbDoc.atoms.get('VIA\u0000v1').data.centerX, 100);
});

test('parseEprj3Project parses official blink .eprj3 schematic connectivity and PCB geometry', (t) => {
  if (!fs.existsSync(BLINK_DIR)) {
    t.skip(`Official blink sample not found at ${BLINK_DIR}`);
    return;
  }

  const proj = parseEprj3Project(BLINK_DIR);
  assert.equal(proj.name, 'blink');
  assert.equal(proj.format, 'folder');
  assert.equal(proj.schematics.length, 1);
  assert.equal(proj.pcbs.length, 1);

  const sch = proj.schematics[0];
  assert.equal(sch.components.length, 9);
  assert.equal(sch.powerFlags.length, 5);
  assert.equal(sch.netPorts.length, 6);
  assert.equal(sch.wires.length, 9);

  const netMap = new Map(sch.nets.map((n) => [n.name, n]));
  assert.ok(netMap.has('SIG'));
  assert.ok(netMap.get('SIG').pins.some((p) => p.designator === 'TP1'));
  assert.ok(netMap.has('VCC'));
  assert.ok(netMap.get('VCC').pins.some((p) => p.designator === 'R1' && p.pinNumber === '1'));

  const pcb = proj.pcbs[0];
  const designators = pcb.components.map((c) => c.designator).sort();
  assert.deepEqual(designators, ['C1', 'C2', 'D1', 'L1', 'L2', 'LED1', 'R1', 'R2', 'TP1']);
  assert.deepEqual(pcb.nets.slice().sort(), ['GND', 'SIG', 'VCC']);
  assert.equal(pcb.tracks.length, 3);
  assert.equal(pcb.vias.length, 1);
  assert.equal(pcb.pours.length, 1);
  assert.equal(pcb.boardOutline.width, 4000);
  assert.equal(pcb.boardOutline.height, 3000);

  const r1 = pcb.components.find((c) => c.designator === 'R1');
  assert.equal(r1.pads.length, 2);
  assert.equal(r1.pads.find((p) => p.num === '1').net, 'VCC');
  assert.equal(r1.pads.find((p) => p.num === '2').net, 'SIG');
});

test('lceda-pro CLI detectClient and formatValidate execute against real installed client', (t) => {
  const client = detectClient();
  if (!client.found) {
    t.skip('lceda-pro desktop client not installed in this environment');
    return;
  }

  assert.match(client.version, /^4\.1\./);

  if (!fs.existsSync(BLINK_DIR)) {
    t.skip(`Official blink sample not found at ${BLINK_DIR}`);
    return;
  }

  const schRes = formatValidate(path.join(BLINK_DIR, 'sch', 'Schematic1', 'P1.esch2'));
  assert.equal(schRes.ok, true);
  assert.equal(schRes.summary.error, 0);

  const pcbRes = formatValidate(path.join(BLINK_DIR, 'pcb', 'PCB1.epcb2'), { lenient: true });
  assert.equal(pcbRes.ok, true);
  assert.equal(pcbRes.summary.error, 0);
  assert.equal(typeof pcbRes.durationMs, 'number');
});
