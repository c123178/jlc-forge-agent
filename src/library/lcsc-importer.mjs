import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeSession, detectClient, invokeCode, openBareEditor } from '../cli/lceda-cli.mjs';
import { parseLogText } from '../eprj3/parser.mjs';
import { formatRecord } from '../eprj3/writer.mjs';
import { querySmtComponent } from '../bom/jlc-smt.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const OFFICIAL_CACHE_PATH = path.join(__dirname, 'official-cache', 'parts.json');

/**
 * Clean outer records from `getDocumentSource` so they contain valid V3 lines ready to embed.
 * Ensures META exists and removes stray empty lines.
 * @param {string} srcText
 * @param {string} expectedDocType
 * @param {string} fallbackUuid
 * @param {string} fallbackTitle
 * @returns {string[]}
 */
function normalizeSourceLines(srcText, expectedDocType, fallbackUuid, fallbackTitle) {
  const rawLines = String(srcText || '')
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const out = [];
  let hasMeta = false;
  let hasDochead = false;
  let docClient = '0000000000000000';

  for (const line of rawLines) {
    const clean = line.endsWith('|') ? line.slice(0, -1) : line;
    const sep = clean.indexOf('||');
    if (sep === -1) continue;
    const outerStr = clean.slice(0, sep);
    const innerStr = clean.slice(sep + 2);
    let outer;
    try {
      outer = JSON.parse(outerStr);
    } catch {
      continue;
    }
    // Strip extra `client` field from non-DOCHEAD outer envelopes if present
    const normalizedHead = outer.type === 'DOCHEAD'
      ? { type: 'DOCHEAD' }
      : { type: outer.type, ticket: outer.ticket ?? 1, id: outer.id };

    if (outer.type === 'DOCHEAD') {
      hasDochead = true;
      try {
        const inner = JSON.parse(innerStr);
        if (inner.client) docClient = inner.client;
      } catch {
        // ignore
      }
    }
    if (outer.type === 'META') hasMeta = true;

    out.push(`${JSON.stringify(normalizedHead)}||${innerStr}|`);
  }

  if (!hasDochead) {
    const now = Date.now();
    out.unshift(
      formatRecord(
        { type: 'DOCHEAD' },
        {
          docType: expectedDocType,
          client: docClient,
          uuid: fallbackUuid,
          updateTime: now,
          version: String(now),
          editVersion: '4.1.126',
          user: {},
        },
      ),
    );
  }
  if (!hasMeta) {
    out.splice(
      1,
      0,
      formatRecord(
        { type: 'META', ticket: 1, id: 'META' },
        {
          title: fallbackTitle,
          description: '',
          tags: [],
          ...(expectedDocType === 'SYMBOL' ? { docType: 2 } : {}),
          source: `${fallbackUuid}|0819f05c4eef4c71ace90d822a990e87`,
        },
      ),
    );
  }
  return out;
}

function buildDeviceLines({ deviceUuid, name, symbolUuid, symbolName, footprintUuid, footprintName, property }) {
  const now = Date.now();
  const attrs = {
    Symbol: symbolUuid,
    Designator: property?.Designator || 'U?',
    Name: property?.Value && property.Name === '={Value}' ? property.Value : name,
    Description: property?.Description || '',
    Footprint: footprintUuid,
    'Supplier Part': property?.['Supplier Part'] || '',
    Supplier: property?.Supplier || 'LCSC',
    Manufacturer: property?.Manufacturer || '',
    'Manufacturer Part': property?.['Manufacturer Part'] || name,
    'JLCPCB Part Class': property?.['JLCPCB Part Class'] || '',
    'Add into BOM': 'yes',
    'Convert to PCB': 'yes',
    FootprintName: JSON.stringify({ name: footprintName, uuid: footprintUuid, source: '' }),
    SymbolName: JSON.stringify({ name: symbolName, uuid: symbolUuid, source: '' }),
  };

  if (property?.Value) attrs.Value = property.Value;

  return [
    formatRecord(
      { type: 'DOCHEAD' },
      {
        docType: 'DEVICE',
        client: '0000000000000000',
        uuid: deviceUuid,
        updateTime: now,
        version: String(now),
        editVersion: '2.3.0',
        user: {},
      },
    ),
    formatRecord(
      { type: 'META', ticket: 1, id: 'META' },
      {
        title: attrs.Name || name,
        tags: [],
        source: `${deviceUuid}|0819f05c4eef4c71ace90d822a990e87`,
        images: [],
        attributes: attrs,
      },
    ),
  ];
}

function extractSymbolGeometry(symbolLines) {
  const { docs } = parseLogText(symbolLines.join('\n'));
  const doc = docs.find((d) => d.docType === 'SYMBOL') || docs[0];
  if (!doc) return { pins: [], bbox: null };

  const attrsByParent = new Map();
  for (const a of doc.atoms.values()) {
    if (a.type !== 'ATTR' || !a.data?.parentId) continue;
    if (!attrsByParent.has(a.data.parentId)) attrsByParent.set(a.data.parentId, {});
    attrsByParent.get(a.data.parentId)[a.data.key] = a.data.value;
  }

  const pins = [];
  for (const a of doc.atoms.values()) {
    if (a.type !== 'PIN') continue;
    const pa = attrsByParent.get(a.id) || {};
    pins.push({
      id: a.id,
      number: String(pa['Pin Number'] ?? ''),
      name: String(pa['Pin Name'] ?? ''),
      pinType: String(pa['Pin Type'] ?? ''),
      x: a.data.x ?? 0,
      y: a.data.y ?? 0,
      length: a.data.length ?? 0,
      rotation: a.data.rotation ?? 0,
    });
  }

  let bbox = null;
  for (const a of doc.atoms.values()) {
    if (a.type === 'PART' && Array.isArray(a.data?.BBOX)) {
      bbox = a.data.BBOX;
      break;
    }
  }
  return { pins, bbox };
}

function extractFootprintGeometry(fpLines) {
  const { docs } = parseLogText(fpLines.join('\n'));
  const doc = docs.find((d) => d.docType === 'FOOTPRINT') || docs[0];
  if (!doc) return { pads: [], bounds: null };

  const pads = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const a of doc.atoms.values()) {
    if (a.type !== 'PAD') continue;
    const p = a.data;
    const w = p.defaultPad?.width ?? 20;
    const h = p.defaultPad?.height ?? 20;
    const cx = p.centerX ?? 0;
    const cy = p.centerY ?? 0;
    const hole = p.hole?.diameter ?? (typeof p.hole === 'number' ? p.hole : 0);
    pads.push({
      id: a.id,
      num: String(p.num ?? ''),
      centerX: cx,
      centerY: cy,
      width: w,
      height: h,
      layerId: p.layerId ?? 1,
      holeDiameter: hole,
    });
    minX = Math.min(minX, cx - w / 2);
    maxX = Math.max(maxX, cx + w / 2);
    minY = Math.min(minY, cy - h / 2);
    maxY = Math.max(maxY, cy + h / 2);
  }

  const bounds = Number.isFinite(minX)
    ? {
        minX: Math.round(minX * 100) / 100,
        minY: Math.round(minY * 100) / 100,
        maxX: Math.round(maxX * 100) / 100,
        maxY: Math.round(maxY * 100) / 100,
      }
    : { minX: -40, minY: -40, maxX: 40, maxY: 40 };

  return { pads, bounds };
}

/**
 * Fetch authentic V3 SYMBOL + FOOTPRINT + DEVICE documents from local JLCEDA Pro client
 * for one or more LCSC C-numbers, enrich with JLCPCB SMT stock info, and persist to official cache.
 * @param {string[]} lcscCodes
 * @param {{ save?: boolean, checkSmt?: boolean }} [options]
 */
export async function fetchLcscPartsFromClient(lcscCodes, { save = true, checkSmt = true } = {}) {
  const client = detectClient();
  if (!client.found) {
    throw new Error('lceda-pro desktop client not found. Cannot harvest official library parts.');
  }

  const normalized = lcscCodes.map((c) => String(c).trim().toUpperCase()).filter((c) => /^C\d+$/.test(c));
  if (normalized.length === 0) {
    throw new Error('Provide at least one valid LCSC part code (e.g. C23186).');
  }

  const { sessionId } = openBareEditor({ headless: true });
  const harvestedRaw = { results: {} };
  try {
    const chunkSize = 4;
    for (let i = 0; i < normalized.length; i += chunkSize) {
      const batch = normalized.slice(i, i + chunkSize);
      const batchRes = invokeCode(
        sessionId,
        `const codes = __CLI__.args.codes;
const sysUuid = await eda.lib_LibrariesList.getSystemLibraryUuid();
const results = {};
for (const code of codes) {
  try {
    const hits = await eda.lib_Device.searchByProperties({ supplierId: code }, sysUuid, undefined, undefined, 5, 1);
    if (!Array.isArray(hits) || hits.length === 0) {
      results[code] = { found: false, error: 'No system library match for ' + code };
      continue;
    }
    const exact = hits.find((h) => String(h.otherProperty?.['Supplier Part'] || '').toUpperCase() === code) || hits[0];
    const dev = await eda.lib_Device.get(exact.uuid, sysUuid);
    const symUuid = dev?.association?.symbolUuid || exact.symbol?.uuid;
    const fpUuid = dev?.association?.footprintUuid || exact.footprint?.uuid;
    const symSrc = symUuid ? await eda.lib_Symbol.getDocumentSource(symUuid, sysUuid) : null;
    const fpSrc = fpUuid ? await eda.lib_Footprint.getDocumentSource(fpUuid, sysUuid) : null;
    results[code] = {
      found: Boolean(dev && symSrc && fpSrc),
      deviceUuid: dev?.uuid || exact.uuid,
      name: dev?.name || exact.name,
      symbolUuid: symUuid,
      symbolName: exact.symbol?.name || dev?.name || code,
      footprintUuid: fpUuid,
      footprintName: exact.footprint?.name || exact.otherProperty?.['Supplier Footprint'] || '',
      property: exact.otherProperty || dev?.property || {},
      association: dev?.association || {},
      symSrc,
      fpSrc,
    };
  } catch (e) {
    results[code] = { found: false, error: e?.message || String(e) };
  }
}
return { sysUuid, results };`,
        { args: { codes: batch }, timeout: 60000 },
      );
      Object.assign(harvestedRaw.results, batchRes?.results || {});
    }
  } finally {
    closeSession(sessionId, { destroy: true });
  }

  const cache = loadOfficialCache();
  const output = {};

  for (const code of normalized) {
    const raw = harvestedRaw?.results?.[code];
    if (!raw || !raw.found) {
      output[code] = { found: false, error: raw?.error || 'Harvest failed' };
      continue;
    }

    const symbolLines = normalizeSourceLines(raw.symSrc, 'SYMBOL', raw.symbolUuid, raw.symbolName);
    const footprintLines = normalizeSourceLines(raw.fpSrc, 'FOOTPRINT', raw.footprintUuid, raw.footprintName);
    const deviceLines = buildDeviceLines({
      deviceUuid: raw.deviceUuid,
      name: raw.name,
      symbolUuid: raw.symbolUuid,
      symbolName: raw.symbolName,
      footprintUuid: raw.footprintUuid,
      footprintName: raw.footprintName,
      property: raw.property,
    });

    const symGeo = extractSymbolGeometry(symbolLines);
    const fpGeo = extractFootprintGeometry(footprintLines);

    let smtInfo = null;
    if (checkSmt) {
      const smtRes = await querySmtComponent(code, { online: true });
      if (smtRes.ok && smtRes.items.length > 0) {
        smtInfo = smtRes.items.find((x) => x.componentCode?.toUpperCase() === code) || smtRes.items[0];
      }
    }

    const entry = {
      lcscPart: code,
      name: raw.name,
      value: raw.property?.Value || raw.name,
      designatorPrefix: String(raw.property?.Designator || 'U?').replace(/\?.*$/, '') || 'U',
      footprint: raw.footprintName,
      description: raw.property?.Description || '',
      manufacturer: raw.property?.Manufacturer || '',
      manufacturerPart: raw.property?.['Manufacturer Part'] || raw.name,
      jlcPartClass: smtInfo?.libraryType === 'base'
        ? 'Basic Part'
        : (smtInfo?.preferredComponentFlag ? 'Preferred Part' : (raw.property?.['JLCPCB Part Class'] || 'Extended Part')),
      libraryType: smtInfo?.libraryType || (raw.property?.['JLCPCB Part Class'] === 'Basic Part' ? 'base' : 'expand'),
      preferredComponentFlag: Boolean(smtInfo?.preferredComponentFlag),
      stockCount: smtInfo?.stockCount ?? null,
      unitPriceUsd: smtInfo?.unitPriceUsd ?? null,
      deviceUuid: raw.deviceUuid,
      symbolUuid: raw.symbolUuid,
      footprintUuid: raw.footprintUuid,
      pins: symGeo.pins,
      symbolBbox: symGeo.bbox,
      pads: fpGeo.pads,
      footprintBounds: fpGeo.bounds,
      symbolLines,
      footprintLines,
      deviceLines,
      harvestedAt: new Date().toISOString(),
    };

    cache.parts[code] = entry;
    output[code] = {
      found: true,
      name: entry.name,
      footprint: entry.footprint,
      pins: entry.pins.length,
      pads: entry.pads.length,
      libraryType: entry.libraryType,
      stockCount: entry.stockCount,
    };
  }

  if (save) {
    fs.mkdirSync(path.dirname(OFFICIAL_CACHE_PATH), { recursive: true });
    cache.updatedAt = new Date().toISOString();
    cache.clientVersion = client.version;
    fs.writeFileSync(OFFICIAL_CACHE_PATH, JSON.stringify(cache, null, 2), 'utf8');
  }

  return output;
}

export function loadOfficialCache() {
  if (!fs.existsSync(OFFICIAL_CACHE_PATH)) {
    return { version: 1, updatedAt: null, clientVersion: null, parts: {} };
  }
  return JSON.parse(fs.readFileSync(OFFICIAL_CACHE_PATH, 'utf8'));
}
