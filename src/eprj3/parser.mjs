import fs from 'node:fs';
import path from 'node:path';

const DEG_TO_RAD = Math.PI / 180;
const COPPER_LAYER_IDS = new Set([1, 2, ...Array.from({ length: 32 }, (_, i) => 15 + i)]);

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

function quantKey(x, y) {
  return `${Math.round(x * 100)},${Math.round(y * 100)}`;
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

function transformSchPoint(localX, localY, comp) {
  const mx = comp.isMirror ? -localX : localX;
  const rot = rotatePoint(mx, localY, comp.rotation || 0);
  return {
    x: round4((comp.x || 0) + rot.x),
    y: round4((comp.y || 0) + rot.y),
  };
}

function transformPcbPoint(localX, localY, comp) {
  const isBottom = comp.layerId === 2;
  const mx = isBottom ? -localX : localX;
  const rot = rotatePoint(mx, localY, comp.angle || 0);
  return {
    x: round4((comp.x || 0) + rot.x),
    y: round4((comp.y || 0) + rot.y),
  };
}

function pointOnSegment(px, py, x1, y1, x2, y2, eps = 0.05) {
  const minX = Math.min(x1, x2) - eps;
  const maxX = Math.max(x1, x2) + eps;
  const minY = Math.min(y1, y2) - eps;
  const maxY = Math.max(y1, y2) + eps;
  if (px < minX || px > maxX || py < minY || py > maxY) return false;

  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < eps * eps) {
    return Math.hypot(px - x1, py - y1) <= eps;
  }
  const cross = Math.abs((px - x1) * dy - (py - y1) * dx);
  return cross / Math.sqrt(lenSq) <= eps;
}

class UnionFind {
  constructor() {
    this.parent = new Map();
  }
  find(x) {
    if (!this.parent.has(x)) this.parent.set(x, x);
    let root = x;
    while (this.parent.get(root) !== root) {
      root = this.parent.get(root);
    }
    let cur = x;
    while (cur !== root) {
      const next = this.parent.get(cur);
      this.parent.set(cur, root);
      cur = next;
    }
    return root;
  }
  union(a, b) {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(rb, ra);
  }
}

/**
 * Parse EasyEDA V3 JSON-Lines log text into segmented documents with eventual consistency resolved.
 * Handles `DOCHEAD` boundaries, `ticket` precedence, and `|||` / `||""|` deletion markers.
 * @param {string} content
 * @returns {{ docs: Array<{ docType: string, uuid: string, client: string, header: any, meta: any, atoms: Map<string, { type: string, id: string, ticket: number, data: any, line: number }>, recordsCount: number, deletedCount: number, maxTicket: number }> }}
 */
export function parseLogText(content) {
  const lines = String(content || '').replace(/^\uFEFF/, '').split(/\r?\n/);
  const docs = [];
  let current = null;
  const latestMap = new Map();

  const flushDoc = () => {
    if (!current) return;
    const atoms = new Map();
    let deletedCount = 0;
    let maxTicket = 0;

    for (const [key, rec] of latestMap.entries()) {
      if (rec.ticket > maxTicket) maxTicket = rec.ticket;
      if (rec.deleted) {
        deletedCount += 1;
        continue;
      }
      atoms.set(key, rec);
      if (rec.type === 'META') {
        current.meta = rec.data;
      }
    }

    current.atoms = atoms;
    current.deletedCount = deletedCount;
    current.maxTicket = maxTicket;
    docs.push(current);
    latestMap.clear();
  };

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i].trim();
    if (!rawLine) continue;

    const clean = rawLine.endsWith('|') ? rawLine.slice(0, -1) : rawLine;
    const sepIdx = clean.indexOf('||');
    if (sepIdx === -1) continue;

    const outerStr = clean.slice(0, sepIdx);
    const innerStr = clean.slice(sepIdx + 2);

    let outer;
    try {
      outer = JSON.parse(outerStr);
    } catch {
      continue;
    }

    const deleted = innerStr === '' || innerStr === '""';
    let inner = null;
    if (!deleted) {
      try {
        inner = JSON.parse(innerStr);
      } catch {
        continue;
      }
    }

    if (outer.type === 'DOCHEAD') {
      flushDoc();
      current = {
        docType: inner?.docType || 'UNKNOWN',
        uuid: inner?.uuid || '',
        client: inner?.client || '',
        header: inner || {},
        meta: null,
        atoms: new Map(),
        recordsCount: 1,
        deletedCount: 0,
        maxTicket: 0,
      };
      continue;
    }

    if (!current) continue;
    current.recordsCount += 1;

    const id = outer.id ?? '';
    const ticket = typeof outer.ticket === 'number' ? outer.ticket : 0;
    const atomKey = `${outer.type}\u0000${id}`;
    const existing = latestMap.get(atomKey);

    if (!existing || ticket >= existing.ticket) {
      latestMap.set(atomKey, {
        type: outer.type,
        id,
        ticket,
        deleted,
        data: inner,
        line: i + 1,
      });
    }
  }

  flushDoc();
  return { docs };
}

function parsePolyBounds(polyData) {
  const pathArr = polyData?.path;
  if (!Array.isArray(pathArr) || pathArr.length === 0) return null;

  const first = pathArr[0];
  if (Array.isArray(first)) {
    const boxes = pathArr.map((sub) => parsePolyBounds({ path: sub })).filter(Boolean);
    if (boxes.length === 0) return null;
    return boxes.reduce((acc, b) => ({
      minX: Math.min(acc.minX, b.minX),
      minY: Math.min(acc.minY, b.minY),
      maxX: Math.max(acc.maxX, b.maxX),
      maxY: Math.max(acc.maxY, b.maxY),
    }));
  }

  if (first === 'R' && pathArr.length >= 5) {
    const x = Number(pathArr[1]);
    const y = Number(pathArr[2]);
    const w = Number(pathArr[3]);
    const h = Number(pathArr[4]);
    return {
      minX: round4(Math.min(x, x + w)),
      maxX: round4(Math.max(x, x + w)),
      minY: round4(Math.min(y, y - h)),
      maxY: round4(Math.max(y, y - h)),
    };
  }

  if (first === 'CIRCLE' && pathArr.length >= 4) {
    const cx = Number(pathArr[1]);
    const cy = Number(pathArr[2]);
    const r = Math.abs(Number(pathArr[3]));
    return {
      minX: round4(cx - r),
      maxX: round4(cx + r),
      minY: round4(cy - r),
      maxY: round4(cy + r),
    };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < pathArr.length; ) {
    const tok = pathArr[i];
    if (typeof tok === 'string') {
      if (tok === 'ARC') {
        i += 2; // skip command + angle, next two numbers are endpoint x, y
      } else {
        i += 1;
      }
      continue;
    }
    const x = Number(tok);
    const y = Number(pathArr[i + 1]);
    if (Number.isFinite(x) && Number.isFinite(y)) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    i += 2;
  }

  if (!Number.isFinite(minX)) return null;
  return { minX: round4(minX), minY: round4(minY), maxX: round4(maxX), maxY: round4(maxY) };
}

function buildAttrsByParent(atoms) {
  const byParent = new Map();
  for (const atom of atoms.values()) {
    if (atom.type !== 'ATTR') continue;
    const pid = atom.data?.parentId;
    if (!pid) continue;
    if (!byParent.has(pid)) byParent.set(pid, {});
    const key = atom.data.key;
    if (key) {
      byParent.get(pid)[key] = atom.data.value;
    }
  }
  return byParent;
}

function parseSchematicSheet(filePath, sheetMeta) {
  const content = fs.readFileSync(filePath, 'utf8');
  const { docs } = parseLogText(content);

  const symbolsByUuid = new Map();
  const devicesByUuid = new Map();
  const schPages = [];

  for (const doc of docs) {
    if (doc.docType === 'SYMBOL') {
      const attrsByParent = buildAttrsByParent(doc.atoms);
      const pins = [];
      for (const atom of doc.atoms.values()) {
        if (atom.type !== 'PIN') continue;
        const pinAttrs = attrsByParent.get(atom.id) || {};
        pins.push({
          id: atom.id,
          x: atom.data.x ?? 0,
          y: atom.data.y ?? 0,
          length: atom.data.length ?? 0,
          rotation: atom.data.rotation ?? 0,
          name: pinAttrs['Pin Name'] ?? '',
          number: pinAttrs['Pin Number'] ?? '',
          pinType: pinAttrs['Pin Type'] ?? '',
        });
      }
      symbolsByUuid.set(doc.uuid, {
        uuid: doc.uuid,
        title: doc.meta?.title || '',
        docTypeNum: doc.meta?.docType ?? 2,
        pins,
      });
    } else if (doc.docType === 'DEVICE') {
      devicesByUuid.set(doc.uuid, {
        uuid: doc.uuid,
        title: doc.meta?.title || '',
        attributes: doc.meta?.attributes || {},
      });
    } else if (doc.docType === 'SCH_PAGE') {
      schPages.push(doc);
    }
  }

  const mainPage = schPages[0];
  if (!mainPage) {
    return {
      title: sheetMeta.title,
      filePath,
      docUuid: null,
      components: [],
      powerFlags: [],
      netPorts: [],
      specialSymbols: [],
      wires: [],
      nets: [],
      unconnectedPins: [],
    };
  }

  const attrsByParent = buildAttrsByParent(mainPage.atoms);
  const components = [];
  const powerFlags = [];
  const netPorts = [];
  const specialSymbols = [];
  const wireMap = new Map();

  for (const atom of mainPage.atoms.values()) {
    if (atom.type === 'WIRE') {
      const wAttrs = attrsByParent.get(atom.id) || {};
      wireMap.set(atom.id, {
        id: atom.id,
        netName: wAttrs.NET ?? null,
        segments: [],
      });
    }
  }

  for (const atom of mainPage.atoms.values()) {
    if (atom.type === 'LINE') {
      const w = wireMap.get(atom.data?.lineGroup);
      if (w) {
        w.segments.push({
          id: atom.id,
          startX: atom.data.startX,
          startY: atom.data.startY,
          endX: atom.data.endX,
          endY: atom.data.endY,
        });
      }
    }
  }

  for (const atom of mainPage.atoms.values()) {
    if (atom.type !== 'COMPONENT') continue;
    const comp = atom.data;
    const cAttrs = attrsByParent.get(atom.id) || {};
    const symbolUuid = cAttrs.Symbol || null;
    const deviceUuid = cAttrs.Device || null;
    const sym = symbolUuid ? symbolsByUuid.get(symbolUuid) : null;
    const dev = deviceUuid ? devicesByUuid.get(deviceUuid) : null;

    if (sym?.docTypeNum === 20) continue; // Drawing frame (e.g. Drawing-Symbol_A4)

    let parsedDevName = null;
    if (typeof comp.attrs?.DeviceName === 'string') {
      try {
        parsedDevName = JSON.parse(comp.attrs.DeviceName);
      } catch {
        parsedDevName = { name: comp.attrs.DeviceName };
      }
    }

    const pins = (sym?.pins || []).map((p) => {
      const tip = transformSchPoint(p.x, p.y, comp);
      return {
        number: p.number,
        name: p.name,
        pinType: p.pinType,
        tipX: tip.x,
        tipY: tip.y,
      };
    });

    const entry = {
      id: atom.id,
      designator: cAttrs.Designator || null,
      name: cAttrs.Name || dev?.attributes?.Name || parsedDevName?.name || sym?.title || '',
      globalNetName: cAttrs['Global Net Name'] || null,
      symbolUuid,
      deviceUuid,
      footprintUuid: cAttrs.Footprint || dev?.attributes?.Footprint || null,
      lcscPart: cAttrs['Supplier Part'] || cAttrs['LCSC Part'] || dev?.attributes?.['Supplier Part'] || null,
      x: comp.x || 0,
      y: comp.y || 0,
      rotation: comp.rotation || 0,
      isMirror: Boolean(comp.isMirror),
      pins,
    };

    if (sym?.docTypeNum === 18) {
      powerFlags.push(entry);
    } else if (sym?.docTypeNum === 19 || sym?.docTypeNum === 25) {
      netPorts.push(entry);
    } else if (!entry.designator && !entry.globalNetName && comp.attrs?.DeviceName == null) {
      specialSymbols.push(entry);
    } else {
      components.push(entry);
    }
  }

  // Build schematic electrical connectivity via Union-Find
  const uf = new UnionFind();
  const wires = Array.from(wireMap.values());
  const allWirePoints = [];

  for (const w of wires) {
    if (w.segments.length === 0) continue;
    const wireNode = `W:${w.id}`;
    for (const seg of w.segments) {
      const k1 = `P:${quantKey(seg.startX, seg.startY)}`;
      const k2 = `P:${quantKey(seg.endX, seg.endY)}`;
      uf.union(wireNode, k1);
      uf.union(wireNode, k2);
      allWirePoints.push({ key: k1, x: seg.startX, y: seg.startY });
      allWirePoints.push({ key: k2, x: seg.endX, y: seg.endY });
    }
  }

  // Connect T-junctions: any wire endpoint or pin tip lying on a wire segment
  const attachPointToSegments = (ptKey, px, py) => {
    for (const w of wires) {
      for (const seg of w.segments) {
        if (pointOnSegment(px, py, seg.startX, seg.startY, seg.endX, seg.endY)) {
          uf.union(ptKey, `W:${w.id}`);
        }
      }
    }
  };

  for (const wp of allWirePoints) {
    attachPointToSegments(wp.key, wp.x, wp.y);
  }

  const namedAnchorByNet = new Map();
  const registerNamedAnchor = (netName, nodeKey) => {
    if (!netName) return;
    if (!namedAnchorByNet.has(netName)) {
      namedAnchorByNet.set(netName, nodeKey);
    } else {
      uf.union(namedAnchorByNet.get(netName), nodeKey);
    }
  };

  for (const w of wires) {
    if (w.netName) {
      registerNamedAnchor(w.netName, `W:${w.id}`);
    }
  }

  for (const flag of [...powerFlags, ...netPorts]) {
    const netName = flag.globalNetName || flag.name;
    const tip = flag.pins[0]
      ? { x: flag.pins[0].tipX, y: flag.pins[0].tipY }
      : { x: flag.x, y: flag.y };
    const ptKey = `P:${quantKey(tip.x, tip.y)}`;
    attachPointToSegments(ptKey, tip.x, tip.y);
    registerNamedAnchor(netName, ptKey);
  }

  const allPinRefs = [];
  for (const comp of components) {
    for (const pin of comp.pins) {
      const ptKey = `P:${quantKey(pin.tipX, pin.tipY)}`;
      attachPointToSegments(ptKey, pin.tipX, pin.tipY);
      allPinRefs.push({
        componentId: comp.id,
        designator: comp.designator || comp.name || comp.id,
        pinNumber: pin.number,
        pinName: pin.name,
        tipX: pin.tipX,
        tipY: pin.tipY,
        ptKey,
      });
    }
  }

  const groupLabels = new Map();
  for (const [netName, anchorKey] of namedAnchorByNet.entries()) {
    const root = uf.find(anchorKey);
    if (!groupLabels.has(root)) groupLabels.set(root, new Set());
    groupLabels.get(root).add(netName);
  }

  const groups = new Map();
  const ensureGroup = (root) => {
    if (!groups.has(root)) {
      groups.set(root, { pins: [], wires: [], explicitNames: Array.from(groupLabels.get(root) || []) });
    }
    return groups.get(root);
  };

  for (const w of wires) {
    ensureGroup(uf.find(`W:${w.id}`)).wires.push(w.id);
  }
  for (const ref of allPinRefs) {
    ensureGroup(uf.find(ref.ptKey)).pins.push({
      designator: ref.designator,
      pinNumber: ref.pinNumber,
      pinName: ref.pinName,
      x: ref.tipX,
      y: ref.tipY,
    });
  }

  let anonIdx = 1;
  const nets = [];
  const unconnectedPins = [];

  for (const grp of groups.values()) {
    if (grp.pins.length === 1 && grp.wires.length === 0 && grp.explicitNames.length === 0) {
      unconnectedPins.push(grp.pins[0]);
      continue;
    }
    if (grp.pins.length === 0 && grp.wires.length === 0) continue;
    const netName = grp.explicitNames[0] || `NET_ANON_${anonIdx++}`;
    nets.push({
      name: netName,
      explicitNames: grp.explicitNames,
      pins: grp.pins,
      wireCount: grp.wires.length,
    });
  }

  return {
    title: sheetMeta.title,
    filePath,
    docUuid: mainPage.uuid,
    components,
    powerFlags,
    netPorts,
    specialSymbols,
    wires,
    nets,
    unconnectedPins,
  };
}

function parsePcbDocument(filePath, pcbMeta) {
  const content = fs.readFileSync(filePath, 'utf8');
  const { docs } = parseLogText(content);

  const footprintsByUuid = new Map();
  const devicesByUuid = new Map();
  const pcbDocs = [];

  for (const doc of docs) {
    if (doc.docType === 'FOOTPRINT') {
      const pads = [];
      const shapeBoxes = [];
      const silkBoxes = [];
      for (const atom of doc.atoms.values()) {
        if (atom.type === 'PAD') {
          const p = atom.data;
          pads.push({
            id: atom.id,
            num: String(p.num ?? ''),
            centerX: p.centerX ?? 0,
            centerY: p.centerY ?? 0,
            layerId: p.layerId ?? 1,
            width: p.defaultPad?.width ?? 0,
            height: p.defaultPad?.height ?? 0,
            padType: p.defaultPad?.padType ?? 'RECT',
            holeDiameter: p.hole?.diameter ?? (typeof p.hole === 'number' ? p.hole : 0),
          });
        } else if (atom.type === 'POLY') {
          const b = parsePolyBounds(atom.data);
          if (b) {
            if (atom.data.layerId === 48) shapeBoxes.push(b);
            else if (atom.data.layerId === 3 || atom.data.layerId === 4) silkBoxes.push(b);
          }
        }
      }

      const bodySources = shapeBoxes.length > 0 ? shapeBoxes : silkBoxes;
      let localBounds = null;
      if (bodySources.length > 0) {
        localBounds = bodySources.reduce((acc, b) => ({
          minX: Math.min(acc.minX, b.minX),
          minY: Math.min(acc.minY, b.minY),
          maxX: Math.max(acc.maxX, b.maxX),
          maxY: Math.max(acc.maxY, b.maxY),
        }));
      }

      footprintsByUuid.set(doc.uuid, {
        uuid: doc.uuid,
        title: doc.meta?.title || '',
        pads,
        localBounds,
      });
    } else if (doc.docType === 'DEVICE') {
      devicesByUuid.set(doc.uuid, {
        uuid: doc.uuid,
        title: doc.meta?.title || '',
        attributes: doc.meta?.attributes || {},
      });
    } else if (doc.docType === 'PCB') {
      pcbDocs.push(doc);
    }
  }

  const mainPcb = pcbDocs[0];
  if (!mainPcb) {
    return {
      title: pcbMeta.title,
      filePath,
      docUuid: null,
      boardOutline: null,
      nets: [],
      components: [],
      tracks: [],
      vias: [],
      pours: [],
      fills: [],
      regions: [],
      strings: [],
      rules: [],
    };
  }

  const attrsByParent = buildAttrsByParent(mainPcb.atoms);
  const padNetMap = new Map();
  const nets = [];
  const outlines = [];
  const tracks = [];
  const vias = [];
  const pours = [];
  const fills = [];
  const regions = [];
  const strings = [];
  const rules = [];
  const components = [];

  for (const atom of mainPcb.atoms.values()) {
    if (atom.type === 'PAD_NET') {
      let keyId;
      try {
        keyId = JSON.parse(atom.id);
      } catch {
        keyId = null;
      }
      if (Array.isArray(keyId) && keyId[0] === 'PAD_NET') {
        const [, compId, padNum, padId] = keyId;
        padNetMap.set(`${compId}:${padNum}`, atom.data?.padNet || '');
        if (padId) padNetMap.set(`${compId}:id:${padId}`, atom.data?.padNet || '');
      }
    } else if (atom.type === 'NET') {
      let keyId;
      try {
        keyId = JSON.parse(atom.id);
      } catch {
        keyId = null;
      }
      const name = Array.isArray(keyId) ? keyId[1] : '';
      if (name) nets.push(name);
    }
  }

  for (const atom of mainPcb.atoms.values()) {
    const d = atom.data;
    if (atom.type === 'POLY') {
      if (d.layerId === 11 || d.polyType === 'BOARD_OUTLINE') {
        const bounds = parsePolyBounds(d);
        if (bounds) outlines.push({ id: atom.id, path: d.path, bounds });
      }
    } else if (atom.type === 'LINE') {
      if (COPPER_LAYER_IDS.has(d.layerId)) {
        tracks.push({
          id: atom.id,
          net: d.netName || '',
          layerId: d.layerId,
          startX: d.startX,
          startY: d.startY,
          endX: d.endX,
          endY: d.endY,
          width: d.width ?? 0,
          locked: Boolean(d.locked),
        });
      }
    } else if (atom.type === 'VIA') {
      vias.push({
        id: atom.id,
        net: d.netName || '',
        x: d.centerX,
        y: d.centerY,
        holeDiameter: d.holeDiameter ?? 0,
        viaDiameter: d.viaDiameter ?? 0,
        viaType: d.viaType || 'NORMAL',
      });
    } else if (atom.type === 'POUR') {
      pours.push({
        id: atom.id,
        name: d.name || '',
        net: d.netName || '',
        layerId: d.layerId,
        bounds: parsePolyBounds(d),
        keepIsland: Boolean(d.keepIsland),
      });
    } else if (atom.type === 'FILL') {
      fills.push({
        id: atom.id,
        net: d.netName || '',
        layerId: d.layerId,
        bounds: parsePolyBounds(d),
      });
    } else if (atom.type === 'REGION') {
      regions.push({
        id: atom.id,
        name: d.name || '',
        layerId: d.layerId,
        regionType: d.regionType || 'PROHIBIT',
        prohibitType: d.prohibitType || [],
        bounds: parsePolyBounds(d),
        path: d.path,
      });
    } else if (atom.type === 'STRING') {
      strings.push({
        id: atom.id,
        layerId: d.layerId,
        text: d.text || '',
        x: d.x,
        y: d.y,
      });
    } else if (atom.type === 'RULE') {
      rules.push({ id: atom.id, ruleState: d.ruleState, ruleContext: d.ruleContext });
    } else if (atom.type === 'COMPONENT') {
      const cAttrs = attrsByParent.get(atom.id) || {};
      let devMeta = null;
      if (typeof d.attrs?.DeviceName === 'string') {
        try {
          devMeta = JSON.parse(d.attrs.DeviceName);
        } catch {
          devMeta = { name: d.attrs.DeviceName };
        }
      }
      const fpUuid = cAttrs.Footprint || null;
      const fp = fpUuid ? footprintsByUuid.get(fpUuid) : null;
      const devUuid = cAttrs.Device || devMeta?.uuid || null;
      const dev = devUuid ? devicesByUuid.get(devUuid) : null;

      const compRot90 = Math.abs(Math.round(d.angle || 0) % 180) === 90;
      const worldPads = (fp?.pads || []).map((p) => {
        const wPos = transformPcbPoint(p.centerX, p.centerY, d);
        const padNet = padNetMap.get(`${atom.id}:${p.num}`)
          || padNetMap.get(`${atom.id}:id:${p.id}`)
          || '';
        let padLayer = p.layerId;
        if (d.layerId === 2 && (padLayer === 1 || padLayer === 2)) {
          padLayer = padLayer === 1 ? 2 : 1;
        }
        return {
          num: p.num,
          x: wPos.x,
          y: wPos.y,
          layerId: padLayer,
          width: compRot90 ? p.height : p.width,
          height: compRot90 ? p.width : p.height,
          holeDiameter: p.holeDiameter,
          net: padNet,
        };
      });

      let bodyBounds = null;
      if (fp?.localBounds) {
        const lb = fp.localBounds;
        const corners = [
          transformPcbPoint(lb.minX, lb.minY, d),
          transformPcbPoint(lb.maxX, lb.minY, d),
          transformPcbPoint(lb.maxX, lb.maxY, d),
          transformPcbPoint(lb.minX, lb.maxY, d),
        ];
        bodyBounds = {
          minX: round4(Math.min(...corners.map((c) => c.x))),
          minY: round4(Math.min(...corners.map((c) => c.y))),
          maxX: round4(Math.max(...corners.map((c) => c.x))),
          maxY: round4(Math.max(...corners.map((c) => c.y))),
        };
      }

      components.push({
        id: atom.id,
        designator: cAttrs.Designator || null,
        name: devMeta?.name || dev?.attributes?.Name || cAttrs.Name || '',
        footprint: fp?.title || fpUuid || '',
        footprintUuid: fpUuid,
        deviceUuid: devUuid,
        lcscPart: cAttrs['Supplier Part'] || cAttrs['LCSC Part'] || dev?.attributes?.['Supplier Part'] || null,
        layerId: d.layerId ?? 1,
        x: d.x ?? 0,
        y: d.y ?? 0,
        angle: d.angle ?? 0,
        locked: Boolean(d.locked),
        pads: worldPads,
        bodyBounds,
      });
    }
  }

  let boardOutline = null;
  if (outlines.length > 0) {
    const merged = outlines.map((o) => o.bounds).reduce((acc, b) => ({
      minX: Math.min(acc.minX, b.minX),
      minY: Math.min(acc.minY, b.minY),
      maxX: Math.max(acc.maxX, b.maxX),
      maxY: Math.max(acc.maxY, b.maxY),
    }));
    boardOutline = {
      ...merged,
      width: round4(merged.maxX - merged.minX),
      height: round4(merged.maxY - merged.minY),
      shapes: outlines,
    };
  }

  return {
    title: pcbMeta.title,
    filePath,
    docUuid: mainPcb.uuid,
    boardOutline,
    nets,
    components,
    tracks,
    vias,
    pours,
    fills,
    regions,
    strings,
    rules,
  };
}

function walkFiles(dir, ext) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, ext));
    } else if (entry.name.toLowerCase().endsWith(ext)) {
      results.push(full);
    }
  }
  return results;
}

/**
 * Resolve the project directory and `.eprj3` index file from either path.
 * @param {string} targetPath
 * @returns {{ projectDir: string, indexFile: string }}
 */
export function resolveEprj3Paths(targetPath) {
  const resolved = path.resolve(targetPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Path does not exist: ${resolved}`);
  }
  const stat = fs.statSync(resolved);
  if (stat.isFile()) {
    if (!resolved.toLowerCase().endsWith('.eprj3')) {
      throw new Error(`Expected .eprj3 file or project directory, got: ${resolved}`);
    }
    return { projectDir: path.dirname(resolved), indexFile: resolved };
  }
  const files = fs.readdirSync(resolved).filter((f) => f.toLowerCase().endsWith('.eprj3'));
  if (files.length === 0) {
    throw new Error(`No .eprj3 index file found in directory: ${resolved}`);
  }
  return { projectDir: resolved, indexFile: path.join(resolved, files[0]) };
}

/**
 * Parse a complete EasyEDA Pro `.eprj3` folder project into a structured JSON model.
 * @param {string} targetPath
 */
export function parseEprj3Project(targetPath) {
  const { projectDir, indexFile } = resolveEprj3Paths(targetPath);
  const indexData = JSON.parse(fs.readFileSync(indexFile, 'utf8').replace(/^\uFEFF/, ''));

  const profile = indexData.profile || {};
  const schematicsMeta = profile.schematics || {};
  const sheetsMeta = profile.sheets || {};
  const pcbsMeta = profile.pcbs || {};

  const sheetFiles = [];
  const seenSheetPaths = new Set();
  for (const sheet of Object.values(sheetsMeta)) {
    const sch = schematicsMeta[sheet.schematic_uuid];
    if (!sch) continue;
    const candidate = path.join(projectDir, 'sch', sch.name, `${sheet.title}.esch2`);
    if (fs.existsSync(candidate)) {
      sheetFiles.push({ filePath: candidate, title: sheet.title, schematic: sch.name });
      seenSheetPaths.add(path.resolve(candidate));
    }
  }
  for (const f of walkFiles(path.join(projectDir, 'sch'), '.esch2')) {
    const abs = path.resolve(f);
    if (!seenSheetPaths.has(abs)) {
      sheetFiles.push({
        filePath: abs,
        title: path.basename(abs, '.esch2'),
        schematic: path.basename(path.dirname(abs)),
      });
    }
  }

  const pcbFiles = [];
  const seenPcbPaths = new Set();
  for (const pcb of Object.values(pcbsMeta)) {
    const candidate = path.join(projectDir, 'pcb', `${pcb.title}.epcb2`);
    if (fs.existsSync(candidate)) {
      pcbFiles.push({ filePath: candidate, title: pcb.title });
      seenPcbPaths.add(path.resolve(candidate));
    }
  }
  for (const f of walkFiles(path.join(projectDir, 'pcb'), '.epcb2')) {
    const abs = path.resolve(f);
    if (!seenPcbPaths.has(abs)) {
      pcbFiles.push({ filePath: abs, title: path.basename(abs, '.epcb2') });
    }
  }

  const schematics = sheetFiles.map((s) => parseSchematicSheet(s.filePath, s));
  const pcbs = pcbFiles.map((p) => parsePcbDocument(p.filePath, p));

  return {
    projectPath: projectDir,
    indexFile,
    name: indexData.name || path.basename(projectDir),
    format: indexData.format || 'folder',
    schematics,
    pcbs,
    summary: {
      sheetCount: schematics.length,
      pcbCount: pcbs.length,
      schematicComponents: schematics.reduce((n, s) => n + s.components.length, 0),
      schematicNets: schematics.reduce((n, s) => n + s.nets.length, 0),
      pcbComponents: pcbs.reduce((n, p) => n + p.components.length, 0),
      pcbNets: pcbs.reduce((n, p) => n + p.nets.length, 0),
      pcbTracks: pcbs.reduce((n, p) => n + p.tracks.length, 0),
      pcbVias: pcbs.reduce((n, p) => n + p.vias.length, 0),
      pcbPours: pcbs.reduce((n, p) => n + p.pours.length, 0),
      pcbRegions: pcbs.reduce((n, p) => n + p.regions.length, 0),
    },
  };
}
