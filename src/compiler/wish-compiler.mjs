import fs from 'node:fs';
import path from 'node:path';
import { formatValidate } from '../cli/lceda-cli.mjs';
import { formatRecord, hex16, writeRawLines } from '../eprj3/writer.mjs';
import { parseLogText } from '../eprj3/parser.mjs';
import { buildPowerFlagDocs, getCatalogPart } from '../library/catalog.mjs';
import { isGroundNet, isPowerNet } from '../review/rules-config.mjs';
import { reviewProject } from '../review/engine.mjs';
import { resolveWishToSpec, validateCircuitSpec } from './spec-schema.mjs';

const MM_TO_MIL = 39.37007874;
const DEG_TO_RAD = Math.PI / 180;
const CLIENT_ID = 'c1cf322c07fa0591';
const OWNER_ID = '20aeade44088e2e347e517a80ad48f8b';

function round2(n) {
  return Math.round(n * 100) / 100;
}

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

function dist(x1, y1, x2, y2) {
  return Math.hypot(x2 - x1, y2 - y1);
}

function pointToSegmentDist(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function segmentsIntersect(ax, ay, bx, by, cx, cy, dx, dy) {
  const ccw = (p1x, p1y, p2x, p2y, p3x, p3y) => (p3y - p1y) * (p2x - p1x) > (p2y - p1y) * (p3x - p1x);
  return ccw(ax, ay, cx, cy, dx, dy) !== ccw(bx, by, cx, cy, dx, dy)
    && ccw(ax, ay, bx, by, cx, cy) !== ccw(ax, ay, bx, by, dx, dy);
}

function segmentToSegmentDist(ax, ay, bx, by, cx, cy, dx, dy) {
  if (segmentsIntersect(ax, ay, bx, by, cx, cy, dx, dy)) return 0;
  return Math.min(
    pointToSegmentDist(ax, ay, cx, cy, dx, dy),
    pointToSegmentDist(bx, by, cx, cy, dx, dy),
    pointToSegmentDist(cx, cy, ax, ay, bx, by),
    pointToSegmentDist(dx, dy, ax, ay, bx, by),
  );
}

function segmentToBoxDist(x1, y1, x2, y2, box) {
  if (x1 >= box.minX && x1 <= box.maxX && y1 >= box.minY && y1 <= box.maxY) return 0;
  if (x2 >= box.minX && x2 <= box.maxX && y2 >= box.minY && y2 <= box.maxY) return 0;
  const corners = [
    [box.minX, box.minY, box.maxX, box.minY],
    [box.maxX, box.minY, box.maxX, box.maxY],
    [box.maxX, box.maxY, box.minX, box.maxY],
    [box.minX, box.maxY, box.minX, box.minY],
  ];
  let best = Infinity;
  for (const [cx, cy, dx, dy] of corners) {
    best = Math.min(best, segmentToSegmentDist(x1, y1, x2, y2, cx, cy, dx, dy));
  }
  return best;
}

function rotatePoint(x, y, deg) {
  if (!deg) return { x: round4(x), y: round4(y) };
  const rad = deg * DEG_TO_RAD;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return {
    x: round4(x * c - y * s),
    y: round4(x * s + y * c),
  };
}

function transformSchPoint(lx, ly, comp) {
  const rot = rotatePoint(lx, ly, comp.rotation || 0);
  return { x: round2(comp.x + rot.x), y: round2(comp.y + rot.y) };
}

function transformPcbPoint(lx, ly, comp) {
  const mx = comp.layerId === 2 ? -lx : lx;
  const rot = rotatePoint(mx, ly, comp.angle || 0);
  return { x: round4(comp.xMil + rot.x), y: round4(comp.yMil + rot.y) };
}

function parsePolyBounds(polyData) {
  const pathArr = polyData?.path;
  if (!Array.isArray(pathArr) || pathArr.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < pathArr.length; ) {
    const tok = pathArr[i];
    if (typeof tok === 'string') {
      i += tok === 'ARC' ? 2 : 1;
      continue;
    }
    const x = Number(tok);
    const y = Number(pathArr[i + 1]);
    if (Number.isFinite(x) && Number.isFinite(y)) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    i += 2;
  }
  return Number.isFinite(minX) ? { minX, minY, maxX, maxY } : null;
}

function computeFootprintLocalBounds(part) {
  const doc = parseLogText((part.footprintLines || []).join('\n')).docs[0];
  const boxes = [];
  if (doc) {
    for (const atom of doc.atoms.values()) {
      if (atom.type === 'POLY' && (atom.data.layerId === 48 || atom.data.layerId === 3)) {
        const b = parsePolyBounds(atom.data);
        if (b) boxes.push(b);
      }
    }
  }
  for (const p of part.pads || []) {
    const hw = (p.width || 20) / 2;
    const hh = (p.height || 20) / 2;
    boxes.push({
      minX: (p.centerX || 0) - hw,
      maxX: (p.centerX || 0) + hw,
      minY: (p.centerY || 0) - hh,
      maxY: (p.centerY || 0) + hh,
    });
  }
  if (boxes.length === 0) return { minX: -50, minY: -50, maxX: 50, maxY: 50 };
  return boxes.reduce((a, b) => ({
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  }));
}

function buildPcbPreamble(pcbUuid, boardUuid, now) {
  const primitives = [
    ['["PRIMITIVE","ALL"]', true, false],
    ['["PRIMITIVE","COMPONENT"]', true, true],
    ['["PRIMITIVE","PROPERTY"]', true, true],
    ['["PRIMITIVE","TRACK"]', true, true],
    ['["PRIMITIVE","FPC_STIFFENER"]', true, true],
    ['["PRIMITIVE","TESTPOINT"]', true, true],
    ['["PRIMITIVE","PAD"]', true, true],
    ['["PRIMITIVE","VIA"]', true, true],
    ['["PRIMITIVE","SUTUREHOLE"]', true, true],
    ['["PRIMITIVE","TEXT"]', true, true],
    ['["PRIMITIVE","IMAGE"]', true, true],
    ['["PRIMITIVE","PICTURE"]', true, true],
    ['["PRIMITIVE","DIMENSION"]', true, true],
    ['["PRIMITIVE","BOARDOUTLINE"]', true, true],
    ['["PRIMITIVE","SLOTREGION"]', true, true],
    ['["PRIMITIVE","COPPEROUTLINE"]', true, true],
    ['["PRIMITIVE","COPPERFILLED"]', true, true],
    ['["PRIMITIVE","FILLREGIEN"]', true, true],
    ['["PRIMITIVE","PROHIBITEDREGION"]', true, true],
    ['["PRIMITIVE","LINE"]', true, true],
    ['["PRIMITIVE","CONSTRAINT"]', true, true],
    ['["PRIMITIVE","PADSPAIR"]', true, false],
    ['["PRIMITIVE","NETWORK"]', true, false],
    ['["PRIMITIVE","TEARDROP"]', true, true],
    ['["PRIMITIVE",null]', true, false],
    ['["PRIMITIVE","GROUP"]', true, false],
    ['["PRIMITIVE","LOCKED"]', true, true],
    ['["PRIMITIVE","UNLOCKED"]', true, true],
    ['["PRIMITIVE","SHELL"]', true, true],
    ['["PRIMITIVE","BOSS"]', true, true],
    ['["PRIMITIVE","CREASE"]', true, true],
    ['["PRIMITIVE","SIDESHELLCUT"]', true, true],
    ['["PRIMITIVE","TOPSHELLCUT"]', true, true],
    ['["PRIMITIVE","TOPBOTTOMENTITY"]', true, true],
    ['["PRIMITIVE","SIDEENTITY"]', true, true],
    ['["PRIMITIVE","D3BODY"]', true, true],
  ];

  const layers = [
    [1, 'TOP', 'Top Layer', true, true, false, '#ff0000', '#7f0000'],
    [2, 'BOTTOM', 'Bottom Layer', true, true, false, '#0000ff', '#00007f'],
    [3, 'TOP_SILK', 'Top Silkscreen Layer', true, true, false, '#ffcc00', '#7f6600'],
    [4, 'BOT_SILK', 'Bottom Silkscreen Layer', true, true, false, '#66cc33', '#336619'],
    [5, 'TOP_SOLDER_MASK', 'Top Solder Mask Layer', true, true, false, '#800080', '#400040'],
    [6, 'BOT_SOLDER_MASK', 'Bottom Solder Mask Layer', true, true, false, '#aa00ff', '#55007f'],
    [7, 'TOP_PASTE_MASK', 'Top Paste Mask Layer', true, true, false, '#808080', '#404040'],
    [8, 'BOT_PASTE_MASK', 'Bottom Paste Mask Layer', true, true, false, '#800000', '#400000'],
    [9, 'TOP_ASSEMBLY', 'Top Assembly Layer', true, true, false, '#33cc99', '#19664c'],
    [10, 'BOT_ASSEMBLY', 'Bottom Assembly Layer', true, true, false, '#5555ff', '#2a2a7f'],
    [11, 'OUTLINE', 'Board Outline Layer', true, true, false, '#ff00ff', '#7f007f'],
    [12, 'MULTI', 'Multi-Layer', true, true, false, '#c0c0c0', '#606060'],
    [13, 'DOCUMENT', 'Document Layer', true, true, false, '#ffffff', '#7f7f7f'],
    [14, 'MECHANICAL', 'Mechanical Layer', true, true, false, '#f022f0', '#781178'],
    [47, 'HOLE', 'Hole Layer', true, true, false, '#222222', '#111111'],
    [48, 'COMPONENT_SHAPE', 'Component Shape Layer', true, false, false, '#00cccc', '#006666'],
    [49, 'COMPONENT_MARKING', 'Component Marking Layer', true, false, false, '#66ffcc', '#337f66'],
    [50, 'PIN_SOLDERING', 'Pin Soldering Layer', true, false, false, '#cc9999', '#664c4c'],
    [51, 'PIN_FLOATING', 'Pin Floating Layer', true, false, false, '#ff99ff', '#7f4c7f'],
    [52, 'COMPONENT_MODEL', 'Component Model Layer', false, false, false, '#ffffff', '#7f7f7f'],
    [361, 'SUBSTRATE', 'Dielectric1', false, false, false, '#000000', '#000000'],
  ];

  const lines = [];
  let t = 1;
  const next = () => t++;
  lines.push(formatRecord({ type: 'DOCHEAD' }, {
    docType: 'PCB',
    client: CLIENT_ID,
    uuid: pcbUuid,
    updateTime: now,
    version: String(now),
    editVersion: '2.3.0',
    user: {},
  }));
  lines.push(formatRecord({ type: 'META', ticket: next() - 1, id: 'META' }, {
    title: 'PCB1',
    parent: '',
    source: '',
    board: boardUuid,
    zIndex: null,
  }));
  for (const [id, display, pick] of primitives) {
    lines.push(formatRecord({ type: 'PRIMITIVE', ticket: next(), id }, { display, pick }));
  }
  lines.push(formatRecord({ type: 'CANVAS', ticket: next(), id: 'CANVAS' }, {
    originX: 0,
    originY: 0,
    unit: 'mil',
    gridXSize: 5,
    gridYSize: 5,
    snapXSize: 5,
    snapYSize: 5,
    altSnapXSize: 1,
    altSnapYSize: 1,
    gridType: 'GRID',
    multiGridType: 'NONE',
    multiGridRatio: 5,
    highlightValue: 0.5,
    layerBrightness: 'NORMAL',
  }));
  for (const [layerId, layerType, layerName, use, show, locked, activeColor, inactiveColor] of layers) {
    lines.push(formatRecord({ type: 'LAYER', ticket: next(), id: `["LAYER",${layerId}]` }, {
      layerId,
      layerType,
      layerName,
      use,
      show,
      locked,
      activeColor,
      activateTransparency: layerId === 5 || layerId === 6 ? 0.7 : 1,
      inactiveColor,
      inactiveTransparency: 1,
    }));
  }
  lines.push(formatRecord({ type: 'ACTIVE_LAYER', ticket: next(), id: 'ACTIVE_LAYER' }, { layerId: 1 }));
  lines.push(formatRecord({ type: 'RULE_TEMPLATE', ticket: next(), id: 'RULE_TEMPLATE' }, { name: 'JLCPCB Capability(Two Layers Board)' }));
  lines.push(formatRecord({ type: 'SILK_OPTS', ticket: next(), id: '["SILK_OPTS",3]' }, { defaultColor: '#000000', baseColor: '#FFFFFF' }));
  lines.push(formatRecord({ type: 'SILK_OPTS', ticket: next(), id: '["SILK_OPTS",4]' }, { defaultColor: '#000000', baseColor: '#FFFFFF' }));
  lines.push(formatRecord({ type: 'PREFERENCE', ticket: next(), id: 'PREFERENCE' }, {
    preferenceConfig: '',
    startTrackWidthFollowLast: false,
    lastTrackWidth: 10,
    startViaSizeFollowLast: false,
    lastViaInnerDiameter: 12.0078,
    lastViaDiameter: 24.0158,
    snap: true,
    routingMode: 'SURROUND',
    routingCorner: 'L45',
    removeLoop: true,
    rotatingObject: false,
    trackFollow: false,
    stretchTrackMinCorner: 1,
    realTimeUpdateUnusedLayers: false,
    unusedPadRange: 'VIA',
    pushVia: 'OPTIMIZA_OPEN',
    pathOptimization4BePushed: 'SINGLE',
    currentPathOptimization4BePushed: 'OPTIMIZA_WEAK',
    removeCircuitsContainingVias: true,
    removeAntenna: true,
  }));
  lines.push(formatRecord({ type: 'PRIMITIVE', ticket: next(), id: '["PRIMITIVE","ALL",0]' }, { display: true, color: null }));
  lines.push(formatRecord({ type: 'PRIMITIVE', ticket: next(), id: '["PRIMITIVE","CURSOR"]' }, { display: true, color: '#00ffff' }));
  lines.push(formatRecord({ type: 'PRIMITIVE', ticket: next(), id: '["PRIMITIVE","BACKGROUND"]' }, { display: true, color: '#000000' }));
  lines.push(formatRecord({ type: 'NET', ticket: next(), id: '["NET",""]' }, ''));

  return { lines, nextTicket: next };
}

function buildSchematicFileLines(spec, { schUuid, pageUuid, now, powerFlagsByNet }) {
  const lines = [];
  const usedLcsc = new Set();

  for (const comp of spec.components) {
    if (usedLcsc.has(comp.lcscPart)) continue;
    usedLcsc.add(comp.lcscPart);
    const part = getCatalogPart(comp.lcscPart);
    lines.push(...part.symbolLines, ...part.footprintLines, ...part.deviceLines);
  }
  for (const pf of powerFlagsByNet.values()) {
    lines.push(...pf.symbolLines, ...pf.deviceLines);
  }

  let t = 1;
  const next = () => t++;
  lines.push(formatRecord({ type: 'DOCHEAD' }, {
    docType: 'SCH_PAGE',
    client: CLIENT_ID,
    uuid: pageUuid,
    updateTime: now,
    version: String(now),
    editVersion: '2.3.0',
    user: {},
  }));
  lines.push(formatRecord({ type: 'CANVAS', ticket: next(), id: 'CANVAS' }, { originX: 0, originY: 0 }));
  lines.push(formatRecord({ type: 'META', ticket: next(), id: 'META' }, {
    title: 'P1',
    schematic: schUuid,
    source: '',
    zIndex: 1,
  }));

  // Partition module boxes + headings
  let z = 1;
  for (const mod of spec.modules || []) {
    const b = mod.schBox;
    if (!b) continue;
    lines.push(formatRecord({ type: 'RECT', ticket: next(), id: hex16() }, {
      groupId: '',
      locked: false,
      zIndex: z++,
      dotX1: b.x1,
      dotY1: b.y1,
      dotX2: b.x2,
      dotY2: b.y2,
      radiusX: 4,
      radiusY: 4,
      rotation: 0,
      strokeColor: '#4A6FA5',
      strokeStyle: 'SHORT_DASH',
      fillColor: '',
      strokeWidth: 1,
      fillStyle: 'NONE',
    }));
    lines.push(formatRecord({ type: 'TEXT', ticket: next(), id: hex16() }, {
      groupId: '',
      locked: false,
      zIndex: z++,
      x: b.x1 + 10,
      y: b.y1 - 15,
      rotation: 0,
      value: mod.title,
      color: '#1F4E78',
      fillColor: null,
      fontFamily: null,
      fontSize: 10,
      strikeout: false,
      underline: false,
      italic: false,
      fontWeight: true,
      align: 'LEFT_MIDDLE',
    }));
  }

  const placeWireStub = (x1, y1, x2, y2, netLabel = null) => {
    const wid = hex16();
    lines.push(formatRecord({ type: 'WIRE', ticket: next(), id: wid }, { zIndex: z++ }));
    lines.push(formatRecord({ type: 'LINE', ticket: next(), id: hex16() }, {
      fillColor: null,
      fillStyle: null,
      strokeColor: null,
      strokeStyle: null,
      strokeWidth: null,
      startX: round2(x1),
      startY: round2(y1),
      endX: round2(x2),
      endY: round2(y2),
      lineGroup: wid,
    }));
    lines.push(formatRecord({ type: 'ATTR', ticket: next(), id: hex16() }, {
      x: null,
      y: null,
      rotation: null,
      color: null,
      fontFamily: null,
      fontSize: null,
      fontWeight: null,
      italic: null,
      underline: null,
      align: null,
      value: '[]',
      keyVisible: null,
      valueVisible: null,
      key: 'Relevance',
      fillColor: null,
      parentId: wid,
      zIndex: 6,
    }));
    if (netLabel) {
      lines.push(formatRecord({ type: 'ATTR', ticket: next(), id: hex16() }, {
        x: round2((x1 + x2) / 2),
        y: round2((y1 + y2) / 2),
        rotation: 0,
        color: null,
        fontFamily: null,
        fontSize: null,
        fontWeight: null,
        italic: null,
        underline: null,
        align: null,
        value: netLabel,
        keyVisible: false,
        valueVisible: true,
        key: 'NET',
        fillColor: null,
        parentId: wid,
        zIndex: 7,
      }));
    }
  };

  const placePowerFlag = (netName, x, y) => {
    const pf = powerFlagsByNet.get(netName);
    if (!pf) return;
    const cid = hex16();
    lines.push(formatRecord({ type: 'COMPONENT', ticket: next(), id: cid }, {
      partId: 'pid8a0e77bacb214e',
      x: round2(x),
      y: round2(y),
      rotation: 0,
      isMirror: false,
      attrs: { Footprints: '[]', Devices: '[]', DeviceName: null, FootprintName: null },
      zIndex: z++,
    }));
    lines.push(formatRecord({ type: 'ATTR', ticket: next(), id: hex16() }, {
      x: round2(x),
      y: round2(y + 15),
      rotation: 0,
      color: null,
      fontFamily: null,
      fontSize: 10,
      fontWeight: null,
      italic: null,
      underline: null,
      align: null,
      value: pf.symbolUuid,
      keyVisible: null,
      valueVisible: null,
      key: 'Symbol',
      fillColor: null,
      parentId: cid,
      zIndex: 1,
      locked: false,
    }));
    lines.push(formatRecord({ type: 'ATTR', ticket: next(), id: hex16() }, {
      x: null,
      y: null,
      rotation: null,
      color: null,
      fontFamily: null,
      fontSize: null,
      fontWeight: null,
      italic: null,
      underline: null,
      align: null,
      value: pf.deviceUuid,
      keyVisible: null,
      valueVisible: null,
      key: 'Device',
      fillColor: null,
      parentId: cid,
      zIndex: 12,
    }));
    lines.push(formatRecord({ type: 'ATTR', ticket: next(), id: hex16() }, {
      x: round2(x),
      y: round2(y + (pf.isGnd ? -25 : 15)),
      rotation: null,
      color: null,
      fontFamily: null,
      fontSize: null,
      fontWeight: null,
      italic: null,
      underline: null,
      align: 'CENTER_MIDDLE',
      value: pf.net,
      keyVisible: null,
      valueVisible: null,
      key: 'Name',
      fillColor: null,
      parentId: cid,
      zIndex: 9,
    }));
    lines.push(formatRecord({ type: 'ATTR', ticket: next(), id: hex16() }, {
      x: round2(x),
      y: round2(y + (pf.isGnd ? -25 : 15)),
      rotation: null,
      color: null,
      fontFamily: null,
      fontSize: null,
      fontWeight: null,
      italic: null,
      underline: null,
      align: 'CENTER_MIDDLE',
      value: pf.net,
      keyVisible: null,
      valueVisible: null,
      key: 'Global Net Name',
      fillColor: null,
      parentId: cid,
      zIndex: 11,
    }));
  };

  for (let i = 0; i < spec.components.length; i += 1) {
    const comp = spec.components[i];
    const part = getCatalogPart(comp.lcscPart);
    const cid = hex16();
    const schComp = {
      x: comp.sch.x,
      y: comp.sch.y,
      rotation: comp.sch.rotation || 0,
      isMirror: false,
    };

    lines.push(formatRecord({ type: 'COMPONENT', ticket: next(), id: cid }, {
      partId: 'pid8a0e77bacb214e',
      x: schComp.x,
      y: schComp.y,
      rotation: schComp.rotation,
      isMirror: false,
      attrs: {
        Footprints: '[]',
        Devices: '[]',
        DeviceName: JSON.stringify({ uuid: part.deviceUuid, name: part.name, source: '' }),
        FootprintName: null,
        pinClass: {},
        differentialPairClass: {},
        Symbols: '[]',
      },
      zIndex: z++,
    }));

    const attrs = [
      ['Symbol', part.symbolUuid, null, null, false],
      ['Device', part.deviceUuid, null, null, false],
      ['Footprint', part.footprintUuid, null, null, false],
      ['Unique ID', `gge${i + 1}`, null, null, false],
      ['Designator', comp.designator, schComp.x + 12, schComp.y + 12, true],
      ['Name', comp.value || part.value || part.name, schComp.x + 12, schComp.y + 22, true],
      ['Supplier Part', comp.lcscPart, null, null, false],
    ];

    for (const [key, val, ax, ay, valVis] of attrs) {
      lines.push(formatRecord({ type: 'ATTR', ticket: next(), id: hex16() }, {
        x: ax,
        y: ay,
        rotation: 0,
        color: null,
        fontFamily: null,
        fontSize: 6.75,
        fontWeight: false,
        italic: false,
        underline: false,
        align: null,
        value: val,
        keyVisible: false,
        valueVisible: valVis,
        key,
        fillColor: null,
        parentId: cid,
        zIndex: z++,
        locked: false,
      }));
    }

    // Fan out EVERY symbol pin so SCH-001 === 0
    for (const pin of part.pins || []) {
      const tip = transformSchPoint(pin.x, pin.y, schComp);
      const rad = (pin.rotation || 0) * DEG_TO_RAD;
      const outLocal = { x: -Math.cos(rad), y: Math.sin(rad) };
      const outWorld = rotatePoint(outLocal.x, outLocal.y, schComp.rotation);
      const ox = Math.abs(outWorld.x) > 0.5 ? Math.sign(outWorld.x) : 0;
      const oy = ox === 0 ? Math.sign(outWorld.y || 1) : 0;

      const assignedNet = comp.pins?.[pin.number] || `NC_${comp.designator}_${pin.number}`;
      const isFlagNet = powerFlagsByNet.has(assignedNet);
      const stubLen = isFlagNet ? 20 : 30;
      const endX = round2(tip.x + ox * stubLen);
      const endY = round2(tip.y + oy * stubLen);

      if (isFlagNet) {
        const pf = powerFlagsByNet.get(assignedNet);
        if (ox !== 0) {
          placeWireStub(tip.x, tip.y, endX, endY, assignedNet);
          const dropY = pf.isGnd ? endY - 15 : endY + 15;
          placeWireStub(endX, endY, endX, dropY, null);
          placePowerFlag(assignedNet, endX, dropY);
        } else if (pf.isGnd && oy > 0) {
          placeWireStub(tip.x, tip.y, tip.x, tip.y + 15, assignedNet);
          placeWireStub(tip.x, tip.y + 15, tip.x + 25, tip.y + 15, null);
          placeWireStub(tip.x + 25, tip.y + 15, tip.x + 25, tip.y, null);
          placePowerFlag(assignedNet, tip.x + 25, tip.y);
        } else if (!pf.isGnd && oy < 0) {
          placeWireStub(tip.x, tip.y, tip.x, tip.y - 15, assignedNet);
          placeWireStub(tip.x, tip.y - 15, tip.x + 25, tip.y - 15, null);
          placeWireStub(tip.x + 25, tip.y - 15, tip.x + 25, tip.y, null);
          placePowerFlag(assignedNet, tip.x + 25, tip.y);
        } else {
          placeWireStub(tip.x, tip.y, endX, endY, assignedNet);
          placePowerFlag(assignedNet, endX, endY);
        }
      } else {
        placeWireStub(tip.x, tip.y, endX, endY, assignedNet);
      }
    }
  }

  return lines;
}

function getPadOutwardDir(pad, comp, part) {
  // Determine orthogonal escape direction away from component center along pad's long axis
  const hw = pad.width || 0;
  const hh = pad.height || 0;
  let ldx = 0;
  let ldy = 0;
  if (Math.abs(hw - hh) > 6 && (part.pads?.length || 0) >= 3) {
    if (hw > hh) {
      ldx = Math.sign(pad.centerX || 1);
    } else {
      ldy = Math.sign(pad.centerY || 1);
    }
  } else {
    if (Math.abs(pad.centerX) >= Math.abs(pad.centerY)) {
      ldx = Math.sign(pad.centerX || 1);
    } else {
      ldy = Math.sign(pad.centerY || 1);
    }
  }
  const mx = comp.pcb.layerId === 2 ? -ldx : ldx;
  const r = rotatePoint(mx, ldy, comp.pcb.angle || 0);
  if (Math.abs(r.x) >= Math.abs(r.y)) {
    return { x: Math.sign(r.x || 1), y: 0 };
  }
  return { x: 0, y: Math.sign(r.y || 1) };
}

/**
 * Octilinear 2-layer A* router on a 10 mil grid producing 45-deg / orthogonal tracks
 * with obstacle avoidance against other-net pads, tracks, vias, board margins, and R/C/L bodies.
 */
function routePcbNets({ widthMil, heightMil, spec, pcbComponents, keepoutZones, clearanceMil = 8 }) {
  const step = 10;
  const cols = Math.floor(widthMil / step) + 1;
  const rows = Math.floor(heightMil / step) + 1;
  const routedTracks = [];
  const routedVias = [];

  const toIdx = (gx, gy, layerIdx) => (layerIdx * rows + gy) * cols + gx;
  const snapGrid = (v, maxV) => Math.max(2, Math.min(Math.floor(maxV / step) - 2, Math.round(v / step)));

  const buildEscapePlan = (wp) => {
    const dir = getPadOutwardDir(wp.pad, wp.comp, wp.part);
    const isFinePitch = wp.comp.designator === 'J1' || wp.part.pads.length > 6;
    if (!isFinePitch) {
      const gx = snapGrid(wp.x, widthMil) * step;
      const gy = snapGrid(wp.y, heightMil) * step;
      return { dir, stubPts: null, gridPt: { x: gx, y: gy } };
    }
    const baseDist = wp.comp.designator === 'J1'
      ? (isPowerNet(wp.net) ? 45 : 75)
      : 45;
    const rawEsc = {
      x: round2(wp.x + dir.x * baseDist),
      y: round2(wp.y + dir.y * baseDist),
    };
    const gx = dir.x !== 0
      ? snapGrid(rawEsc.x + dir.x * 15, widthMil) * step
      : snapGrid(rawEsc.x, widthMil) * step;
    const gy = dir.y !== 0
      ? snapGrid(rawEsc.y + dir.y * 15, heightMil) * step
      : snapGrid(rawEsc.y, heightMil) * step;
    return {
      dir,
      stubPts: [{ x: round2(wp.x), y: round2(wp.y) }, rawEsc, { x: gx, y: gy }],
      gridPt: { x: gx, y: gy },
    };
  };

  // Pre-collect pads + escape corridors for every routed non-GND pin BEFORE A* runs
  // so no net's A* ever slashes across another net's breakout stub.
  const allWorldPads = [];
  const rclKeepouts = [];

  for (const pc of pcbComponents) {
    const part = pc.part;
    const compWorldPads = [];
    for (const p of part.pads || []) {
      const pos = transformPcbPoint(p.centerX, p.centerY, {
        xMil: pc.comp.pcb.xMil,
        yMil: pc.comp.pcb.yMil,
        angle: pc.comp.pcb.angle || 0,
        layerId: pc.comp.pcb.layerId || 1,
      });
      const swapWH = Math.abs(Math.round(pc.comp.pcb.angle || 0) % 180) === 90;
      const pw = swapWH ? (p.height || 20) : (p.width || 20);
      const ph = swapWH ? (p.width || 20) : (p.height || 20);
      const net = pc.comp.pins?.[p.num] || '';
      let lid = p.layerId || 1;
      if (pc.comp.pcb.layerId === 2 && (lid === 1 || lid === 2)) {
        lid = lid === 1 ? 2 : 1;
      }
      const wp = {
        compDesignator: pc.comp.designator,
        comp: pc.comp,
        part,
        pad: p,
        num: p.num,
        net,
        x: pos.x,
        y: pos.y,
        w: pw,
        h: ph,
        layerId: lid,
        box: { minX: pos.x - pw / 2, maxX: pos.x + pw / 2, minY: pos.y - ph / 2, maxY: pos.y + ph / 2 },
      };
      allWorldPads.push(wp);
      compWorldPads.push(wp);
    }

    if (/^(R|C|L)\d+/.test(pc.comp.designator) && compWorldPads.length === 2) {
      const [p1, p2] = compWorldPads;
      const span = dist(p1.x, p1.y, p2.x, p2.y);
      if (span >= 12) {
        const cx = (p1.x + p2.x) / 2;
        const cy = (p1.y + p2.y) / 2;
        const innerHalfW = Math.max(4, span * 0.5 - Math.max(p1.w, p1.h) * 0.45);
        const innerHalfH = Math.max(6, Math.min(p1.w, p1.h) * 0.4);
        const isHoriz = Math.abs(p1.x - p2.x) >= Math.abs(p1.y - p2.y);
        rclKeepouts.push({
          layerId: pc.comp.pcb.layerId || 1,
          minX: cx - (isHoriz ? innerHalfW : innerHalfH),
          maxX: cx + (isHoriz ? innerHalfW : innerHalfH),
          minY: cy - (isHoriz ? innerHalfH : innerHalfW),
          maxY: cy + (isHoriz ? innerHalfH : innerHalfW),
        });
      }
    }
  }

  // Group routable non-GND, non-NC nets
  const netPadGroups = new Map();
  for (const wp of allWorldPads) {
    if (!wp.net || /^NC_/i.test(wp.net) || isGroundNet(wp.net)) continue;
    if (!netPadGroups.has(wp.net)) netPadGroups.set(wp.net, []);
    netPadGroups.get(wp.net).push(wp);
  }

  // Pre-build & register breakout stubs so A* sees every fine-pitch pad escape
  const escapeByPad = new Map();
  for (const [netName, pads] of netPadGroups.entries()) {
    if (pads.length < 2) continue;
    const tw = isPowerNet(netName)
      ? (spec.constraints?.powerWidthMil || 22)
      : (spec.constraints?.signalWidthMil || 10);
    for (const wp of pads) {
      const plan = buildEscapePlan(wp);
      escapeByPad.set(wp, plan);
      if (plan.stubPts) {
        for (let k = 0; k < plan.stubPts.length - 1; k += 1) {
          const s = plan.stubPts[k];
          const e = plan.stubPts[k + 1];
          if (Math.hypot(e.x - s.x, e.y - s.y) >= 4.5) {
            routedTracks.push({
              net: netName,
              layerId: 1,
              width: tw,
              startX: s.x,
              startY: s.y,
              endX: e.x,
              endY: e.y,
            });
          }
        }
      }
    }
  }

  // Route signals & power in deterministic order: shorter-span nets first, power rails cleanly routed
  const netEntries = Array.from(netPadGroups.entries())
    .filter(([, pads]) => pads.length >= 2)
    .sort((a, b) => {
      const aPwr = isPowerNet(a[0]) ? 1 : 0;
      const bPwr = isPowerNet(b[0]) ? 1 : 0;
      if (aPwr !== bPwr) return aPwr - bPwr;
      return a[1].length - b[1].length;
    });

  const dirs = [
    [1, 0, 10], [-1, 0, 10], [0, 1, 10], [0, -1, 10],
    [1, 1, 14.14], [1, -1, 14.14], [-1, 1, 14.14], [-1, -1, 14.14],
  ];
  const dirToIndex = (d) => dirs.findIndex(([dx, dy]) => dx === Math.sign(d?.x || 0) && dy === Math.sign(d?.y || 0));

  const isCellSafeForNet = (wx, wy, layerId, netName, trackWidth) => {
    if (wx < 20 || wx > widthMil - 20 || wy < 20 || wy > heightMil - 20) return false;
    const halfW = trackWidth / 2;
    const reqGap = halfW + clearanceMil;

    for (const wp of allWorldPads) {
      if (wp.net === netName) continue;
      if (wp.layerId !== 12 && wp.layerId !== layerId) continue;
      if (
        wx >= wp.box.minX - reqGap && wx <= wp.box.maxX + reqGap
        && wy >= wp.box.minY - reqGap && wy <= wp.box.maxY + reqGap
      ) {
        return false;
      }
    }

    for (const kr of rclKeepouts) {
      if (kr.layerId !== layerId) continue;
      if (
        wx >= kr.minX - halfW - 3 && wx <= kr.maxX + halfW + 3
        && wy >= kr.minY - halfW - 3 && wy <= kr.maxY + halfW + 3
      ) {
        return false;
      }
    }

    for (const tr of routedTracks) {
      if (tr.layerId !== layerId || tr.net === netName) continue;
      if (pointToSegmentDist(wx, wy, tr.startX, tr.startY, tr.endX, tr.endY) < (tr.width + trackWidth) / 2 + clearanceMil) {
        return false;
      }
    }

    for (const v of routedVias) {
      if (v.net === netName) continue;
      if (Math.hypot(wx - v.x, wy - v.y) < v.viaDiameter / 2 + halfW + clearanceMil) {
        return false;
      }
    }

    return true;
  };

  const isViaAllowed = (wx, wy, netName, trackWidth) => {
    if (wx < 30 || wx > widthMil - 30 || wy < 30 || wy > heightMil - 30) return false;
    const viaR = 12 + clearanceMil + 2;
    for (const wp of allWorldPads) {
      if (wp.net === netName) continue;
      if (wx >= wp.box.minX - viaR && wx <= wp.box.maxX + viaR && wy >= wp.box.minY - viaR && wy <= wp.box.maxY + viaR) {
        return false;
      }
    }
    for (const kr of rclKeepouts) {
      if (wx >= kr.minX - 18 && wx <= kr.maxX + 18 && wy >= kr.minY - 18 && wy <= kr.maxY + 18) return false;
    }
    for (const kz of keepoutZones) {
      if (wx >= kz.minX - 14 && wx <= kz.maxX + 14 && wy >= kz.minY - 14 && wy <= kz.maxY + 14) return false;
    }
    for (const tr of routedTracks) {
      if (tr.net === netName) continue;
      if (pointToSegmentDist(wx, wy, tr.startX, tr.startY, tr.endX, tr.endY) < (tr.width / 2) + 12 + clearanceMil) {
        return false;
      }
    }
    for (const v of routedVias) {
      if (v.net === netName) continue;
      if (Math.hypot(wx - v.x, wy - v.y) < 24 + clearanceMil) return false;
    }
    return isCellSafeForNet(wx, wy, 1, netName, trackWidth) && isCellSafeForNet(wx, wy, 2, netName, trackWidth);
  };

  const segmentSafe = (x1, y1, x2, y2, layerId, netName, trackWidth, skipPads = new Set()) => {
    const halfW = trackWidth / 2;
    const minReq = halfW + clearanceMil;
    for (const wp of allWorldPads) {
      if (wp.net === netName || skipPads.has(wp)) continue;
      if (wp.layerId !== 12 && wp.layerId !== layerId) continue;
      if (segmentToBoxDist(x1, y1, x2, y2, wp.box) < minReq - 1.5) return false;
    }
    for (const kr of rclKeepouts) {
      if (kr.layerId !== layerId) continue;
      if (segmentToBoxDist(x1, y1, x2, y2, kr) < halfW + 2) return false;
    }
    for (const tr of routedTracks) {
      if (tr.layerId !== layerId || tr.net === netName) continue;
      if (segmentToSegmentDist(x1, y1, x2, y2, tr.startX, tr.startY, tr.endX, tr.endY) < (tr.width + trackWidth) / 2 + clearanceMil - 1.5) {
        return false;
      }
    }
    for (const v of routedVias) {
      if (v.net === netName) continue;
      if (pointToSegmentDist(v.x, v.y, x1, y1, x2, y2) < v.viaDiameter / 2 + halfW + clearanceMil - 1.5) {
        return false;
      }
    }
    return true;
  };

  const runAStar = (startPt, endPt, netName, trackWidth, entryDir = null) => {
    const startG = { x: snapGrid(startPt.x, widthMil), y: snapGrid(startPt.y, heightMil) };
    const endG = { x: snapGrid(endPt.x, widthMil), y: snapGrid(endPt.y, heightMil) };
    const entryDirIdx = entryDir ? dirToIndex(entryDir) : -1;

    const total = cols * rows * 2;
    const gScore = new Float64Array(total).fill(Infinity);
    const parent = new Int32Array(total).fill(-1);
    const prevDir = new Int8Array(total).fill(-1);
    const closed = new Uint8Array(total);
    const safeCache = new Int8Array(total).fill(-1);

    const checkSafe = (gx, gy, li) => {
      if (gx < 1 || gx >= cols - 1 || gy < 1 || gy >= rows - 1) return false;
      if (gx === startG.x && gy === startG.y && li === 0) return true;
      if (gx === endG.x && gy === endG.y && li === 0) return true;
      const idx = toIdx(gx, gy, li);
      if (safeCache[idx] === -1) {
        safeCache[idx] = isCellSafeForNet(gx * step, gy * step, li === 0 ? 1 : 2, netName, trackWidth) ? 1 : 0;
      }
      return safeCache[idx] === 1;
    };

    // Binary min-heap
    const heapIdx = [];
    const heapF = [];
    const push = (idx, f) => {
      heapIdx.push(idx);
      heapF.push(f);
      let i = heapIdx.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heapF[p] <= heapF[i]) break;
        [heapIdx[p], heapIdx[i]] = [heapIdx[i], heapIdx[p]];
        [heapF[p], heapF[i]] = [heapF[i], heapF[p]];
        i = p;
      }
    };
    const pop = () => {
      const top = heapIdx[0];
      const lastIdx = heapIdx.pop();
      const lastF = heapF.pop();
      if (heapIdx.length > 0) {
        heapIdx[0] = lastIdx;
        heapF[0] = lastF;
        let i = 0;
        const n = heapIdx.length;
        while (true) {
          let best = i;
          const l = 2 * i + 1;
          const r = 2 * i + 2;
          if (l < n && heapF[l] < heapF[best]) best = l;
          if (r < n && heapF[r] < heapF[best]) best = r;
          if (best === i) break;
          [heapIdx[i], heapIdx[best]] = [heapIdx[best], heapIdx[i]];
          [heapF[i], heapF[best]] = [heapF[best], heapF[i]];
          i = best;
        }
      }
      return top;
    };

    const sIdx = toIdx(startG.x, startG.y, 0);
    const eIdx = toIdx(endG.x, endG.y, 0);
    gScore[sIdx] = 0;
    prevDir[sIdx] = entryDirIdx;
    push(sIdx, Math.hypot(endG.x - startG.x, endG.y - startG.y) * step);

    let found = -1;
    let iter = 0;
    while (heapIdx.length > 0 && iter < 40000) {
      iter += 1;
      const cur = pop();
      if (closed[cur]) continue;
      closed[cur] = 1;
      if (cur === eIdx) {
        found = cur;
        break;
      }

      const li = Math.floor(cur / (cols * rows));
      const rem = cur % (cols * rows);
      const gy = Math.floor(rem / cols);
      const gx = rem % cols;
      const cDir = prevDir[cur];

      for (let d = 0; d < dirs.length; d += 1) {
        const [dx, dy, cost] = dirs[d];
        const nx = gx + dx;
        const ny = gy + dy;
        if (!checkSafe(nx, ny, li)) continue;
        // For diagonal moves, also check adjacent cardinal cells so corner doesn't clip tight clearance
        if (dx !== 0 && dy !== 0) {
          if (!checkSafe(gx + dx, gy, li) && !checkSafe(gx, gy + dy, li)) continue;
        }
        const nIdx = toIdx(nx, ny, li);
        if (closed[nIdx]) continue;
        // Encourage collinear & 45° bends, penalize 90° turns and Layer 2 distance slightly
        let bendPenalty = 0;
        if (cDir >= 0 && cDir !== d) {
          const [pdx, pdy] = dirs[cDir];
          const dot = pdx * dx + pdy * dy;
          if (cur === sIdx && dot < 0) continue; // Never hairpin backward from pad breakout
          bendPenalty = dot <= 0 ? 30 : 2;
        }
        const layerCost = li === 1 ? cost * 1.15 : cost;
        const tent = gScore[cur] + layerCost + bendPenalty;
        if (tent < gScore[nIdx]) {
          gScore[nIdx] = tent;
          parent[nIdx] = cur;
          prevDir[nIdx] = d;
          push(nIdx, tent + Math.hypot(endG.x - nx, endG.y - ny) * step);
        }
      }

      // Layer switch (via) if safe
      const otherLi = li === 0 ? 1 : 0;
      if (isViaAllowed(gx * step, gy * step, netName, trackWidth)) {
        const vIdx = toIdx(gx, gy, otherLi);
        if (!closed[vIdx] && checkSafe(gx, gy, otherLi)) {
          const tent = gScore[cur] + 45;
          if (tent < gScore[vIdx]) {
            gScore[vIdx] = tent;
            parent[vIdx] = cur;
            prevDir[vIdx] = -1;
            push(vIdx, tent + Math.hypot(endG.x - gx, endG.y - gy) * step);
          }
        }
      }
    }

    if (found < 0) return null;
    const nodes = [];
    let cur = found;
    while (cur >= 0) {
      const li = Math.floor(cur / (cols * rows));
      const rem = cur % (cols * rows);
      const gy = Math.floor(rem / cols);
      const gx = rem % cols;
      nodes.push({ x: gx * step, y: gy * step, layerId: li === 0 ? 1 : 2 });
      cur = parent[cur];
    }
    nodes.reverse();
    return nodes;
  };

  // Emit simplified segments per layer, replacing any residual 90-degree turns with 45-deg chamfers
  const emitPolyline = (pts, layerId, netName, trackWidth) => {
    if (pts.length < 2) return;
    // Remove duplicate/tiny hops and merge strictly collinear points
    const merged = [pts[0]];
    for (let i = 1; i < pts.length; i += 1) {
      const last = merged[merged.length - 1];
      if (Math.hypot(pts[i].x - last.x, pts[i].y - last.y) < 0.5) continue;
      if (merged.length >= 2) {
        const prev = merged[merged.length - 2];
        const dx1 = last.x - prev.x;
        const dy1 = last.y - prev.y;
        const dx2 = pts[i].x - last.x;
        const dy2 = pts[i].y - last.y;
        const cross = Math.abs(dx1 * dy2 - dy1 * dx2);
        const dot = dx1 * dx2 + dy1 * dy2;
        if (cross < 0.01 && dot > 0) {
          merged[merged.length - 1] = pts[i];
          continue;
        }
      }
      merged.push(pts[i]);
    }
    if (merged.length < 2) return;

    // Chamfer any internal corner with angle < 125 deg into two >= 135 deg corners
    const finalPts = [merged[0]];
    for (let i = 1; i < merged.length - 1; i += 1) {
      const a = finalPts[finalPts.length - 1];
      const b = merged[i];
      const c = merged[i + 1];
      const l1 = Math.hypot(a.x - b.x, a.y - b.y);
      const l2 = Math.hypot(c.x - b.x, c.y - b.y);
      if (l1 >= 10 && l2 >= 10) {
        const dot = Math.max(-1, Math.min(1, ((a.x - b.x) * (c.x - b.x) + (a.y - b.y) * (c.y - b.y)) / (l1 * l2)));
        const angle = (Math.acos(dot) * 180) / Math.PI;
        if (angle < 125) {
          const d = Math.min(12, l1 * 0.35, l2 * 0.35);
          const p1 = { x: round2(b.x + ((a.x - b.x) / l1) * d), y: round2(b.y + ((a.y - b.y) / l1) * d) };
          const p2 = { x: round2(b.x + ((c.x - b.x) / l2) * d), y: round2(b.y + ((c.y - b.y) / l2) * d) };
          if (Math.hypot(p2.x - p1.x, p2.y - p1.y) >= 4.5) {
            finalPts.push(p1, p2);
            continue;
          }
        }
      }
      finalPts.push(b);
    }
    finalPts.push(merged[merged.length - 1]);

    for (let i = 0; i < finalPts.length - 1; i += 1) {
      const s = finalPts[i];
      const e = finalPts[i + 1];
      if (Math.hypot(e.x - s.x, e.y - s.y) < 4.5) continue;
      routedTracks.push({
        net: netName,
        layerId,
        width: trackWidth,
        startX: round2(s.x),
        startY: round2(s.y),
        endX: round2(e.x),
        endY: round2(e.y),
      });
    }
  };

  for (const [netName, pads] of netEntries) {
    const trackWidth = isPowerNet(netName)
      ? (spec.constraints?.powerWidthMil || 22)
      : (spec.constraints?.signalWidthMil || 10);

    // Prim's MST over pads
    const visited = new Set([0]);
    const pairs = [];
    while (visited.size < pads.length) {
      let bestU = 0;
      let bestV = 0;
      let bestD = Infinity;
      for (const u of visited) {
        for (let v = 0; v < pads.length; v += 1) {
          if (visited.has(v)) continue;
          const d = dist(pads[u].x, pads[u].y, pads[v].x, pads[v].y);
          if (d < bestD) {
            bestD = d;
            bestU = u;
            bestV = v;
          }
        }
      }
      visited.add(bestV);
      pairs.push([pads[bestU], pads[bestV]]);
    }

    for (const [pA, pB] of pairs) {
      const escA = escapeByPad.get(pA);
      const escB = escapeByPad.get(pB);
      const gridStart = escA.gridPt;
      const gridEnd = escB.gridPt;

      const nodes = runAStar(gridStart, gridEnd, netName, trackWidth, escA.stubPts ? escA.dir : null);
      if (!nodes || nodes.length < 2) {
        const midX = round2((gridStart.x + gridEnd.x) / 2);
        const layerChoice = segmentSafe(gridStart.x, gridStart.y, midX, gridEnd.y, 1, netName, trackWidth) ? 1 : 2;
        if (layerChoice === 2) {
          routedVias.push({ net: netName, x: gridStart.x, y: gridStart.y, viaDiameter: 24, holeDiameter: 12 });
          routedVias.push({ net: netName, x: gridEnd.x, y: gridEnd.y, viaDiameter: 24, holeDiameter: 12 });
        }
        if (!escA.stubPts && dist(pA.x, pA.y, gridStart.x, gridStart.y) >= 4.5) {
          emitPolyline([{ x: pA.x, y: pA.y }, gridStart], 1, netName, trackWidth);
        }
        emitPolyline([gridStart, { x: midX, y: gridStart.y }, { x: midX, y: gridEnd.y }, gridEnd], layerChoice, netName, trackWidth);
        if (!escB.stubPts && dist(gridEnd.x, gridEnd.y, pB.x, pB.y) >= 4.5) {
          emitPolyline([gridEnd, { x: pB.x, y: pB.y }], 1, netName, trackWidth);
        }
        continue;
      }

      // Connect from escA.gridPt (or pA center if not multi-pin escaped) cleanly along A* path
      let runLayer = nodes[0].layerId;
      let runPts = [];
      if (!escA.stubPts && dist(pA.x, pA.y, gridStart.x, gridStart.y) >= 4.5) {
        // Connect pA directly to nodes[1] if near-collinear/pad-vertex, else to nodes[0]
        runPts.push({ x: round2(pA.x), y: round2(pA.y) }, nodes[0]);
      } else {
        runPts.push(nodes[0]);
      }

      for (let i = 1; i < nodes.length; i += 1) {
        const cur = nodes[i];
        if (cur.layerId !== runLayer) {
          emitPolyline(runPts, runLayer, netName, trackWidth);
          routedVias.push({ net: netName, x: round2(cur.x), y: round2(cur.y), viaDiameter: 24, holeDiameter: 12 });
          runLayer = cur.layerId;
          runPts = [{ x: cur.x, y: cur.y }];
        } else {
          runPts.push(cur);
        }
      }
      if (!escB.stubPts && dist(gridEnd.x, gridEnd.y, pB.x, pB.y) >= 4.5) {
        runPts.push({ x: round2(pB.x), y: round2(pB.y) });
      }
      emitPolyline(runPts, runLayer, netName, trackWidth);
    }
  }

  // Final pass: smooth any residual degree-2 corner < 126 deg (non-pad, non-via vertices)
  // including stub-to-trunk joins, converting 90°/acute bends cleanly to >= 130° chamfers.
  const isPadOrVia = (layerId, x, y) => {
    for (const wp of allWorldPads) {
      if (wp.layerId !== 12 && wp.layerId !== layerId) continue;
      if (Math.hypot(x - wp.x, y - wp.y) <= Math.max(wp.w, wp.h) * 0.5 + 2) return true;
    }
    for (const v of routedVias) {
      if (Math.hypot(x - v.x, y - v.y) <= (v.viaDiameter || 24) * 0.5 + 2) return true;
    }
    return false;
  };
  for (let pass = 0; pass < 30; pass += 1) {
    const vtxMap = new Map();
    const keyOf = (l, net, x, y) => `${l}\u0000${net}\u0000${Math.round(x * 2) / 2},${Math.round(y * 2) / 2}`;
    for (let idx = 0; idx < routedTracks.length; idx += 1) {
      const t = routedTracks[idx];
      if (dist(t.startX, t.startY, t.endX, t.endY) < 4) continue;
      const k1 = keyOf(t.layerId, t.net, t.startX, t.startY);
      const k2 = keyOf(t.layerId, t.net, t.endX, t.endY);
      if (!vtxMap.has(k1)) vtxMap.set(k1, { layerId: t.layerId, net: t.net, x: t.startX, y: t.startY, refs: [] });
      if (!vtxMap.has(k2)) vtxMap.set(k2, { layerId: t.layerId, net: t.net, x: t.endX, y: t.endY, refs: [] });
      vtxMap.get(k1).refs.push({ idx, end: 'start', ox: t.endX, oy: t.endY });
      vtxMap.get(k2).refs.push({ idx, end: 'end', ox: t.startX, oy: t.startY });
    }
    let adjusted = false;
    for (const node of vtxMap.values()) {
      if (node.refs.length !== 2) continue;
      if (isPadOrVia(node.layerId, node.x, node.y)) continue;
      const [r1, r2] = node.refs;
      if (r1.idx === r2.idx) continue;
      const t1 = routedTracks[r1.idx];
      const t2 = routedTracks[r2.idx];
      const l1 = dist(node.x, node.y, r1.ox, r1.oy);
      const l2 = dist(node.x, node.y, r2.ox, r2.oy);
      if (l1 < 5 || l2 < 5) continue;
      const dot = Math.max(-1, Math.min(1, ((r1.ox - node.x) * (r2.ox - node.x) + (r1.oy - node.y) * (r2.oy - node.y)) / (l1 * l2)));
      const deg = (Math.acos(dot) * 180) / Math.PI;
      if (deg >= 126) continue;

      if (deg < 50 && segmentSafe(r1.ox, r1.oy, r2.ox, r2.oy, node.layerId, node.net, t1.width)) {
        // Bypass sharp hairpin directly when safe
        if (r1.end === 'start') { t1.startX = r2.ox; t1.startY = r2.oy; } else { t1.endX = r2.ox; t1.endY = r2.oy; }
        routedTracks.splice(r2.idx, 1);
        adjusted = true;
        break;
      }

      const d = Math.min(16, l1 * 0.45, l2 * 0.45);
      const p1 = { x: round2(node.x + ((r1.ox - node.x) / l1) * d), y: round2(node.y + ((r1.oy - node.y) / l1) * d) };
      const p2 = { x: round2(node.x + ((r2.ox - node.x) / l2) * d), y: round2(node.y + ((r2.oy - node.y) / l2) * d) };
      if (dist(p1.x, p1.y, p2.x, p2.y) >= 4.5 && dist(p1.x, p1.y, r1.ox, r1.oy) >= 4.5 && dist(p2.x, p2.y, r2.ox, r2.oy) >= 4.5) {
        if (r1.end === 'start') { t1.startX = p1.x; t1.startY = p1.y; } else { t1.endX = p1.x; t1.endY = p1.y; }
        if (r2.end === 'start') { t2.startX = p2.x; t2.startY = p2.y; } else { t2.endX = p2.x; t2.endY = p2.y; }
        routedTracks.push({
          net: node.net,
          layerId: node.layerId,
          width: t1.width,
          startX: p1.x,
          startY: p1.y,
          endX: p2.x,
          endY: p2.y,
        });
        adjusted = true;
        break;
      }
    }
    if (!adjusted) break;
  }

  // Add safe GND stitching vias near GND SMD pads (outside keepouts & clear of non-GND copper)
  const gndViasAdded = [];
  for (const wp of allWorldPads) {
    if (!isGroundNet(wp.net) || wp.layerId === 12) continue;
    const candidates = [
      { x: round2(wp.x), y: round2(wp.y - 45) },
      { x: round2(wp.x), y: round2(wp.y + 45) },
      { x: round2(wp.x - 45), y: round2(wp.y) },
      { x: round2(wp.x + 45), y: round2(wp.y) },
    ];
    for (const c of candidates) {
      if (gndViasAdded.some((gv) => Math.hypot(gv.x - c.x, gv.y - c.y) < 120)) continue;
      if (isViaAllowed(c.x, c.y, 'GND', 10)) {
        // Connect pad to via with short Layer 1 GND stub (>= 10 mil)
        const d = Math.hypot(c.x - wp.x, c.y - wp.y);
        if (d >= 10 && segmentSafe(wp.x, wp.y, c.x, c.y, 1, 'GND', 12)) {
          routedTracks.push({
            net: 'GND',
            layerId: 1,
            width: 12,
            startX: round2(wp.x),
            startY: round2(wp.y),
            endX: c.x,
            endY: c.y,
          });
          const viaObj = { net: 'GND', x: c.x, y: c.y, viaDiameter: 24, holeDiameter: 12 };
          routedVias.push(viaObj);
          gndViasAdded.push(viaObj);
          break;
        }
      }
    }
  }

  return { tracks: routedTracks, vias: routedVias };
}

function buildPcbFileLines(spec, { pcbUuid, boardUuid, now, silkVersion }) {
  const widthMil = round2(spec.board.widthMm * MM_TO_MIL);
  const heightMil = round2(spec.board.heightMm * MM_TO_MIL);
  const lines = [];
  const usedLcsc = new Set();
  const pcbComponents = [];

  for (const comp of spec.components) {
    const part = getCatalogPart(comp.lcscPart);
    if (!usedLcsc.has(comp.lcscPart)) {
      usedLcsc.add(comp.lcscPart);
      lines.push(...part.footprintLines, ...part.deviceLines);
    }
    pcbComponents.push({ comp, part, localBounds: computeFootprintLocalBounds(part) });
  }

  const preamble = buildPcbPreamble(pcbUuid, boardUuid, now);
  lines.push(...preamble.lines);
  const next = preamble.nextTicket;

  // Register nets
  const netSet = new Set(['GND']);
  for (const comp of spec.components) {
    for (const netName of Object.values(comp.pins || {})) {
      if (netName && !/^NC_/i.test(netName)) netSet.add(netName);
    }
  }
  for (const netName of netSet) {
    lines.push(formatRecord({ type: 'NET', ticket: next(), id: `["NET","${netName}"]` }, {
      netType: null,
      specialColor: null,
      retLine: true,
      differentialName: null,
      isPositiveNet: false,
      equalLengthGroupName: null,
    }));
  }
  lines.push(formatRecord({ type: 'RULE_SELECTOR', ticket: next(), id: '["RULE_SELECTOR",["NET",""]]' }, ''));

  // Board outline (rectangle origin (0, heightMil) widthMil x heightMil -> [0..widthMil] x [0..heightMil])
  lines.push(formatRecord({ type: 'POLY', ticket: next(), id: hex16() }, {
    partitionId: '',
    groupId: 0,
    netName: '',
    layerId: 11,
    width: 10,
    path: ['R', 0, heightMil, widthMil, heightMil, 0, 0],
    locked: false,
    zIndex: -1,
    polyType: 'BOARD_OUTLINE',
  }));

  // Emit COMPONENT + PAD_NET + ATTR
  for (let i = 0; i < pcbComponents.length; i += 1) {
    const { comp, part } = pcbComponents[i];
    const cid = hex16();
    const pinSwapInfo = {};
    for (const p of part.pads || []) {
      const netName = comp.pins?.[p.num] || '';
      if (netName && !/^NC_/i.test(netName)) {
        lines.push(formatRecord({
          type: 'PAD_NET',
          ticket: next(),
          id: JSON.stringify(['PAD_NET', cid, String(p.num), p.id]),
        }, {
          partitionId: '',
          padNet: netName,
          padLen: null,
          propagationDelay: null,
          attrsMap: {},
        }));
      }
      pinSwapInfo[`${cid}${p.id}`] = { pinClass: '', differentialPairClass: '' };
    }

    lines.push(formatRecord({ type: 'COMPONENT', ticket: next(), id: cid }, {
      partitionId: '',
      groupId: 0,
      layerId: comp.pcb.layerId || 1,
      x: comp.pcb.xMil,
      y: comp.pcb.yMil,
      angle: comp.pcb.angle || 0,
      attrs: {
        'Reuse Block': '',
        'Group ID': '',
        'Channel ID': '',
        'Unique ID': `gge${i + 1}`,
        DeviceName: JSON.stringify({ name: part.name, source: '', uuid: part.deviceUuid }),
        'Supplier Part': comp.lcscPart,
      },
      locked: false,
      zIndex: -1,
      pinSwap: false,
      pinSwapInfo,
      footprintPrimitives: true,
    }));

    const baseAttrs = [
      ['Footprint', part.footprintUuid, null, null, false, 5],
      ['Designator', comp.designator, comp.pcb.xMil, comp.pcb.yMil, true, 6],
      ['Device', part.deviceUuid, null, null, false, -1],
      ['Supplier Part', comp.lcscPart, null, null, false, 7],
    ];
    for (const [k, v, ax, ay, vis, zi] of baseAttrs) {
      lines.push(formatRecord({ type: 'ATTR', ticket: next(), id: hex16() }, {
        partitionId: '',
        groupID: 0,
        parentId: cid,
        layerId: 3,
        x: ax,
        y: ay,
        key: k,
        value: v,
        keyVisible: false,
        valueVisible: vis,
        fontFamily: 'default',
        fontSize: 45,
        strokeWidth: 6,
        bold: 0,
        italic: 0,
        origin: 'LEFT_BOTTOM',
        angle: 0,
        reverse: false,
        expansion: 0,
        mirror: false,
        locked: false,
        zIndex: zi,
        specialColor: null,
      }));
    }
  }

  // Crystal NO_POURS keepout regions (Layers 1 and 2) whenever a crystal exists
  const keepoutZones = [];
  for (const { comp, localBounds } of pcbComponents) {
    const isXtal = /^(Y|X)\d+\b/.test(comp.designator) || /MHZ|KHZ|XTAL|CRYSTAL/i.test(`${comp.value}`);
    if (!isXtal) continue;
    const corners = [
      transformPcbPoint(localBounds.minX, localBounds.minY, comp.pcb),
      transformPcbPoint(localBounds.maxX, localBounds.minY, comp.pcb),
      transformPcbPoint(localBounds.maxX, localBounds.maxY, comp.pcb),
      transformPcbPoint(localBounds.minX, localBounds.maxY, comp.pcb),
    ];
    const minX = round2(Math.min(...corners.map((c) => c.x)) - 25);
    const maxX = round2(Math.max(...corners.map((c) => c.x)) + 25);
    const minY = round2(Math.min(...corners.map((c) => c.y)) - 25);
    const maxY = round2(Math.max(...corners.map((c) => c.y)) + 25);
    keepoutZones.push({ minX, minY, maxX, maxY, designator: comp.designator });

    for (const lid of [1, 2]) {
      lines.push(formatRecord({ type: 'REGION', ticket: next(), id: hex16() }, {
        partitionId: '',
        groupId: 0,
        netName: '',
        layerId: lid,
        width: 2,
        name: `NO_POURS_${comp.designator}_L${lid}`,
        path: ['R', minX, maxY, round2(maxX - minX), round2(maxY - minY), 0, 0],
        regionType: 'PROHIBIT',
        prohibitType: ['COPPER', 'FILL'],
        locked: false,
        zIndex: -1,
      }));
    }
  }

  // Route 2-layer 45-deg tracks & vias
  const routed = routePcbNets({
    widthMil,
    heightMil,
    spec,
    pcbComponents,
    keepoutZones,
    clearanceMil: (spec.constraints?.clearanceMil || 6) + 2,
  });

  for (const t of routed.tracks) {
    lines.push(formatRecord({ type: 'LINE', ticket: next(), id: hex16() }, {
      partitionId: '',
      groupId: 0,
      netName: t.net,
      layerId: t.layerId,
      startX: t.startX,
      startY: t.startY,
      endX: t.endX,
      endY: t.endY,
      width: t.width,
      locked: false,
      zIndex: -1,
    }));
  }

  for (const v of routed.vias) {
    lines.push(formatRecord({ type: 'VIA', ticket: next(), id: hex16() }, {
      partitionId: '',
      groupId: 0,
      netName: v.net,
      ruleName: 'viaSize',
      centerX: v.x,
      centerY: v.y,
      holeDiameter: v.holeDiameter,
      viaDiameter: v.viaDiameter,
      viaType: 'NORMAL',
      topSolderExpansion: null,
      bottomSolderExpansion: null,
      unusedInnerLayers: [],
      locked: false,
      zIndex: -1,
    }));
  }

  // Top & Bottom GND solid copper pours inset 20 mil
  for (const [idx, lid] of [[1, 1], [2, 2]]) {
    lines.push(formatRecord({ type: 'POUR', ticket: next(), id: hex16() }, {
      partitionId: '',
      groupId: 0,
      netName: 'GND',
      layerId: lid,
      width: 0.2,
      name: `POUR_GND_${idx}`,
      order: 0,
      path: [['R', 20, round2(heightMil - 20), round2(widthMil - 40), round2(heightMil - 40), 0, 0]],
      pourType: { pourType: 'SOLID', fineness: 8 },
      keepIsland: false,
      locked: false,
      zIndex: -1,
    }));
  }

  // Silkscreen title & version label
  lines.push(formatRecord({ type: 'STRING', ticket: next(), id: hex16() }, {
    partitionId: '',
    groupId: 0,
    layerId: 3,
    x: round2(widthMil / 2),
    y: round2(heightMil - 55),
    text: `${spec.projectName.toUpperCase()} ${silkVersion}`,
    fontFamily: 'default',
    fontSize: 45,
    strokeWidth: 6,
    bold: 0,
    italic: 0,
    origin: 'CENTER_MIDDLE',
    angle: 0,
    reverse: false,
    expansion: 0,
    mirror: false,
    locked: false,
    zIndex: -1,
  }));

  return { lines, trackCount: routed.tracks.length, viaCount: routed.vias.length, keepoutZones };
}

/**
 * Compile a validated CircuitSpec IR into a complete `.eprj3` project folder
 * and immediately run strict `lceda-pro format validate` + `reviewProject` gates.
 * @param {any} spec
 * @param {string} outputDir
 * @param {{ onlineBom?: boolean, versionLabel?: string, strictGate?: boolean }} [options]
 */
export async function compileCircuitSpec(spec, outputDir, options = {}) {
  const val = validateCircuitSpec(spec);
  if (!val.ok) {
    throw new Error(`Invalid CircuitSpec: ${val.errors.join('; ')}`);
  }

  const absOut = path.resolve(outputDir);
  if (/[^\x00-\x7F]/.test(absOut) || /\s/.test(absOut)) {
    throw new Error(`工程输出路径必须为短纯英文且不含空格（符合嘉立创 CLI 规范）: ${absOut}`);
  }

  fs.mkdirSync(path.join(absOut, 'sch', 'Schematic1'), { recursive: true });
  fs.mkdirSync(path.join(absOut, 'pcb'), { recursive: true });

  const now = Date.now();
  const boardUuid = hex16();
  const schUuid = hex16();
  const pageUuid = hex16();
  const pcbUuid = hex16();
  const silkVersion = options.versionLabel || 'v1.0';

  const tsStr = new Date(now).toISOString().replace('T', ' ').slice(0, 19);
  const eprj3Obj = {
    name: spec.projectName,
    owner_uuid: OWNER_ID,
    creator_uuid: OWNER_ID,
    created_at: tsStr,
    updated_at: tsStr,
    modifier_uuid: OWNER_ID,
    content: '',
    archive: false,
    cbb_project: 0,
    thumb: '',
    ticket: 1,
    g_ticket: 1,
    boards: [],
    block_symbol_attrs_groups: {},
    default_sheet: '',
    branch_uuid: '',
    pcb_count: 1,
    format: 'folder',
    profile: {
      boards: {
        [boardUuid]: { uuid: boardUuid, title: 'Board1', zIndex: 1 },
      },
      schematics: {
        [schUuid]: { uuid: schUuid, name: 'Schematic1', board: boardUuid, source: '', version: String(now), updateTime: now },
      },
      sheets: {
        [pageUuid]: { uuid: pageUuid, title: 'P1', schematic_uuid: schUuid, zIndex: 1, source: '', version: String(now), updateTime: now },
      },
      pcbs: {
        [pcbUuid]: { uuid: pcbUuid, title: 'PCB1', board: boardUuid, parent_uuid: '', source: '', version: String(now), updateTime: now },
      },
      panels: {},
      blockSymbols: {},
      owner: { uuid: OWNER_ID },
      simSchematics: {},
      simulations: {},
    },
    config: { defaultSheet: '', settings: {} },
  };

  const indexFile = path.join(absOut, `${spec.projectName}.eprj3`);
  const ecfgFile = path.join(absOut, 'sch', 'Schematic1', 'Schematic1.ecfg');
  const evarFile = path.join(absOut, 'sch', 'Schematic1', 'Schematic1.evar');
  const schFile = path.join(absOut, 'sch', 'Schematic1', 'P1.esch2');
  const pcbFile = path.join(absOut, 'pcb', 'PCB1.epcb2');

  fs.writeFileSync(indexFile, JSON.stringify(eprj3Obj, null, 2), 'utf8');
  writeRawLines(ecfgFile, [
    formatRecord({ type: 'DOCHEAD' }, { docType: 'SCH', client: CLIENT_ID, uuid: schUuid, updateTime: now, version: String(now), editVersion: '2.3.0', user: {} }),
    formatRecord({ type: 'META', ticket: 1, id: 'META' }, { title: 'Schematic1', source: '', board: boardUuid, zIndex: null }),
    formatRecord({ type: 'RULE', ticket: 2, id: '["RULE","TRACK","copperThickness1oz"]' }, { ruleState: 'DEFAULT', ruleContext: { unit: 'mm', track: { isOpen: true, content: [{ layerId: 1, stroDef: 0.254, stroMax: 2.54, stroMin: 0.127 }] } } }),
  ]);
  fs.writeFileSync(evarFile, '', 'utf8');

  // Collect needed power flags
  const powerFlagsByNet = new Map();
  for (const comp of spec.components) {
    for (const netName of Object.values(comp.pins || {})) {
      if ((isPowerNet(netName) || isGroundNet(netName)) && !powerFlagsByNet.has(netName)) {
        powerFlagsByNet.set(netName, buildPowerFlagDocs(netName));
      }
    }
  }

  const schLines = buildSchematicFileLines(spec, { schUuid, pageUuid, now, powerFlagsByNet });
  writeRawLines(schFile, schLines);

  const pcbBuild = buildPcbFileLines(spec, { pcbUuid, boardUuid, now, silkVersion });
  writeRawLines(pcbFile, pcbBuild.lines);

  // Strict lceda-pro format validate + DFM review gate
  const formatChecks = [schFile, pcbFile].map((fp) => {
    const res = formatValidate(fp, { lenient: false });
    return {
      file: path.relative(absOut, fp),
      ok: res.ok,
      errors: res.summary?.error || 0,
      warnings: res.summary?.warning || 0,
      problems: res.problems?.slice(0, 10) || [],
    };
  });
  const formatOk = formatChecks.every((c) => c.ok);
  const review = await reviewProject(absOut, {
    onlineBom: Boolean(options.onlineBom),
    nativeDrc: false,
    lenientFormat: false,
  });

  const result = {
    ok: formatOk && review.productionGatePassed,
    supported: true,
    projectName: spec.projectName,
    domain: spec.domain,
    projectDir: absOut,
    indexFile,
    boardUuid,
    schematicUuid: schUuid,
    pcbUuid,
    board: spec.board,
    stats: {
      components: spec.components.length,
      tracks: pcbBuild.trackCount,
      vias: pcbBuild.viaCount,
      keepoutZones: pcbBuild.keepoutZones.length,
    },
    formatChecks,
    review: {
      passed: review.passed,
      productionGatePassed: review.productionGatePassed,
      counts: review.counts,
      findings: review.findings,
      bomReport: review.bomReport,
    },
  };

  fs.writeFileSync(path.join(absOut, 'forge-summary.json'), JSON.stringify(result, null, 2), 'utf8');

  if (options.strictGate !== false && (!formatOk || !review.productionGatePassed)) {
    throw new Error(
      `Compiled board failed strict post-compile gate: formatOk=${formatOk}, reviewErrors=${review.counts.error}. Details: ${JSON.stringify(
        review.findings.filter((f) => f.severity === 'error').slice(0, 5),
      )}`,
    );
  }

  return result;
}

/**
 * Compile a natural-language wish prompt directly into a verified `.eprj3` project folder,
 * or return structured refusal if outside supported domains.
 * @param {string} prompt
 * @param {string} outputDir
 * @param {{ domain?: string, projectName?: string, widthMm?: number, heightMm?: number, powerWidthMil?: number, onlineBom?: boolean, strictGate?: boolean }} [options]
 */
export async function compileWish(prompt, outputDir, options = {}) {
  const resolved = resolveWishToSpec(prompt, options);
  if (!resolved.supported) {
    return resolved;
  }
  return compileCircuitSpec(resolved.spec, outputDir, options);
}
