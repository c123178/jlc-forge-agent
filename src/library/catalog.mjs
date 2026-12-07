import { formatRecord, hex16 } from '../eprj3/writer.mjs';
import { loadOfficialCache } from './lcsc-importer.mjs';

/**
 * Built-in authentic EasyEDA Pro NetFlag V3 symbol/device generator (docType: 18),
 * modeled directly after official EasyEDA Pro V3 NetFlag documents (VCC / 5V / GND).
 * @param {string} netName
 */
export function buildPowerFlagDocs(netName) {
  const upper = String(netName || 'VCC').toUpperCase();
  const isGnd = /^(GND|AGND|PGND|DGND|VSS)$/.test(upper);
  const symbolUuid = hex16();
  const deviceUuid = hex16();
  const now = Date.now();

  if (isGnd) {
    const symbolLines = [
      formatRecord({ type: 'DOCHEAD' }, { docType: 'SYMBOL', client: '7b2028218231d842', uuid: symbolUuid, updateTime: now, version: String(now), editVersion: '4.1.35', user: {} }),
      formatRecord({ type: 'META', ticket: 54, id: 'META' }, { title: upper, description: '', tags: [], docType: 18, source: `${symbolUuid}|0819f05c4eef4c71ace90d822a990e87` }),
      formatRecord({ type: 'CANVAS', ticket: 1, id: 'CANVAS' }, { originX: 0, originY: 0 }),
      formatRecord({ type: 'PART', ticket: 2, id: 'pid8a0e77bacb214e' }, { BBOX: [-10, 0, 10, -19], title: '' }),
      formatRecord({ type: 'ATTR', ticket: 4, id: 'e8' }, { partId: 'pid8a0e77bacb214e', groupId: '', locked: false, zIndex: 1, parentId: '', key: 'Symbol', value: 'Ground-GND', keyVisible: false, valueVisible: false, x: 0, y: 30, rotation: 360, color: null, fillColor: null, fontFamily: null, fontSize: 10, strikeout: null, underline: null, italic: null, fontWeight: null, align: null }),
      formatRecord({ type: 'PIN', ticket: 10, id: 'e15' }, { partId: 'pid8a0e77bacb214e', groupId: '', locked: false, zIndex: 4, display: true, x: 0, y: 0, length: 10, rotation: 270, color: null, pinShape: 'NONE' }),
      formatRecord({ type: 'ATTR', ticket: 11, id: 'e16' }, { partId: 'pid8a0e77bacb214e', groupId: '', locked: false, zIndex: 5, parentId: 'e15', key: 'Pin Name', value: 'Pin1', keyVisible: false, valueVisible: false, x: 0, y: 10, rotation: 90, color: null, fillColor: null, fontFamily: null, fontSize: null, strikeout: null, underline: null, italic: null, fontWeight: null, align: 'RIGHT_MIDDLE' }),
      formatRecord({ type: 'ATTR', ticket: 12, id: 'e17' }, { partId: 'pid8a0e77bacb214e', groupId: '', locked: false, zIndex: 6, parentId: 'e15', key: 'Pin Number', value: '1', keyVisible: false, valueVisible: false, x: -1, y: 10, rotation: 90, color: null, fillColor: null, fontFamily: '宋体', fontSize: null, strikeout: null, underline: false, italic: false, fontWeight: false, align: 'LEFT_BOTTOM' }),
      formatRecord({ type: 'ATTR', ticket: 13, id: 'e47' }, { partId: 'pid8a0e77bacb214e', groupId: '', locked: false, zIndex: 7, parentId: 'e15', key: 'Pin Type', value: 'IN', keyVisible: false, valueVisible: false, x: 0, y: 0, rotation: 90, color: null, fillColor: null, fontFamily: null, fontSize: null, strikeout: null, underline: null, italic: null, fontWeight: null, align: 'RIGHT_TOP' }),
      formatRecord({ type: 'POLY', ticket: 15, id: 'e41' }, { partId: 'pid8a0e77bacb214e', groupId: '', locked: false, zIndex: 8, points: [{ x: -10, y: -10 }, { x: 10, y: -10 }], closed: false, strokeColor: null, strokeStyle: null, fillColor: null, strokeWidth: 1, fillStyle: null }),
      formatRecord({ type: 'POLY', ticket: 16, id: 'e42' }, { partId: 'pid8a0e77bacb214e', groupId: '', locked: false, zIndex: 9, points: [{ x: -1, y: -19 }, { x: 1, y: -19 }], closed: false, strokeColor: null, strokeStyle: null, fillColor: null, strokeWidth: 1, fillStyle: null }),
      formatRecord({ type: 'POLY', ticket: 17, id: 'e43' }, { partId: 'pid8a0e77bacb214e', groupId: '', locked: false, zIndex: 10, points: [{ x: -4, y: -16 }, { x: 4, y: -16 }], closed: false, strokeColor: null, strokeStyle: null, fillColor: null, strokeWidth: 1, fillStyle: null }),
      formatRecord({ type: 'POLY', ticket: 18, id: 'e44' }, { partId: 'pid8a0e77bacb214e', groupId: '', locked: false, zIndex: 11, points: [{ x: -7, y: -13 }, { x: 7, y: -13 }], closed: false, strokeColor: null, strokeStyle: null, fillColor: null, strokeWidth: 1, fillStyle: null }),
    ];
    const deviceLines = [
      formatRecord({ type: 'DOCHEAD' }, { docType: 'DEVICE', client: '0000000000000000', uuid: deviceUuid, updateTime: now, version: String(now), editVersion: '2.3.0', user: {} }),
      formatRecord({ type: 'META', ticket: 1, id: 'META' }, { title: upper, tags: ['特殊器件', '网络标识'], source: `${deviceUuid}|0819f05c4eef4c71ace90d822a990e87`, images: [], attributes: { Symbol: symbolUuid, Name: upper, Description: '', 'Global Net Name': upper, SymbolName: JSON.stringify({ name: upper, uuid: symbolUuid, source: '' }) } }),
    ];
    return { net: upper, isGnd: true, symbolUuid, deviceUuid, symbolLines, deviceLines };
  }

  const symbolLines = [
    formatRecord({ type: 'DOCHEAD' }, { docType: 'SYMBOL', client: '7b2028218231d842', uuid: symbolUuid, updateTime: now, version: String(now), editVersion: '4.1.35', user: {} }),
    formatRecord({ type: 'META', ticket: 26, id: 'META' }, { title: upper, description: '', tags: [], docType: 18, source: `${symbolUuid}|0819f05c4eef4c71ace90d822a990e87` }),
    formatRecord({ type: 'CANVAS', ticket: 1, id: 'CANVAS' }, { originX: 0, originY: 0 }),
    formatRecord({ type: 'PART', ticket: 2, id: 'pid8a0e77bacb214e' }, { BBOX: [-5, 10, 5, 0], title: '' }),
    formatRecord({ type: 'ATTR', ticket: 5, id: 'e8' }, { partId: 'pid8a0e77bacb214e', groupId: '', locked: false, zIndex: 1, parentId: '', key: 'Symbol', value: `Power-${upper}`, keyVisible: false, valueVisible: false, x: 0, y: 30, rotation: 360, color: null, fillColor: null, fontFamily: null, fontSize: null, strikeout: null, underline: null, italic: null, fontWeight: null, align: null }),
    formatRecord({ type: 'PIN', ticket: 7, id: 'e11' }, { partId: 'pid8a0e77bacb214e', groupId: '', locked: false, zIndex: 3, display: true, x: 0, y: 0, length: 10, rotation: 90, color: null, pinShape: 'NONE' }),
    formatRecord({ type: 'ATTR', ticket: 8, id: 'e12' }, { partId: 'pid8a0e77bacb214e', groupId: '', locked: false, zIndex: 4, parentId: 'e11', key: 'Pin Name', value: 'Pin1', keyVisible: false, valueVisible: false, x: 0, y: 5, rotation: 90, color: null, fillColor: null, fontFamily: null, fontSize: null, strikeout: null, underline: null, italic: null, fontWeight: null, align: 'LEFT_MIDDLE' }),
    formatRecord({ type: 'ATTR', ticket: 9, id: 'e15' }, { partId: 'pid8a0e77bacb214e', groupId: '', locked: false, zIndex: 5, parentId: 'e11', key: 'Pin Number', value: '1', keyVisible: false, valueVisible: false, x: 0, y: 4.5, rotation: 90, color: null, fillColor: null, fontFamily: null, fontSize: null, strikeout: null, underline: null, italic: null, fontWeight: null, align: null }),
    formatRecord({ type: 'ATTR', ticket: 10, id: 'e20' }, { partId: 'pid8a0e77bacb214e', groupId: '', locked: false, zIndex: 6, parentId: 'e11', key: 'Pin Type', value: 'IN', keyVisible: false, valueVisible: false, x: -14, y: 2, rotation: 90, color: null, fillColor: null, fontFamily: null, fontSize: null, strikeout: null, underline: null, italic: null, fontWeight: null, align: null }),
    formatRecord({ type: 'POLY', ticket: 12, id: 'e23' }, { partId: 'pid8a0e77bacb214e', groupId: '', locked: false, zIndex: 7, points: [{ x: -5, y: 10 }, { x: 5, y: 10 }], closed: false, strokeColor: null, strokeStyle: null, fillColor: null, strokeWidth: null, fillStyle: null }),
    formatRecord({ type: 'POLY', ticket: 13, id: 'e24' }, { partId: 'pid8a0e77bacb214e', groupId: '', locked: false, zIndex: 8, points: [{ x: 0, y: 10 }, { x: 0, y: 5 }], closed: false, strokeColor: null, strokeStyle: null, fillColor: null, strokeWidth: null, fillStyle: null }),
  ];
  const deviceLines = [
    formatRecord({ type: 'DOCHEAD' }, { docType: 'DEVICE', client: '0000000000000000', uuid: deviceUuid, updateTime: now, version: String(now), editVersion: '2.3.0', user: {} }),
    formatRecord({ type: 'META', ticket: 1, id: 'META' }, { title: upper, tags: ['特殊器件', '网络标识'], source: `${deviceUuid}|0819f05c4eef4c71ace90d822a990e87`, images: [], attributes: { Symbol: symbolUuid, Name: upper, Description: '', 'Global Net Name': upper, SymbolName: JSON.stringify({ name: upper, uuid: symbolUuid, source: '' }) } }),
  ];
  return { net: upper, isGnd: false, symbolUuid, deviceUuid, symbolLines, deviceLines };
}

export function getCatalogPart(lcscCode) {
  const cache = loadOfficialCache();
  return cache.parts[String(lcscCode || '').trim().toUpperCase()] || null;
}

export function listCatalogParts() {
  const cache = loadOfficialCache();
  return Object.values(cache.parts).map((p) => ({
    lcscPart: p.lcscPart,
    name: p.name,
    value: p.value,
    footprint: p.footprint,
    libraryType: p.libraryType,
    stockCount: p.stockCount,
    unitPriceUsd: p.unitPriceUsd,
    pins: p.pins?.length || 0,
    pads: p.pads?.length || 0,
  }));
}

/**
 * Find an exact-footprint JLCPCB Base Part replacement in the official catalog.
 * @param {{ footprint?: string, designator?: string, name?: string }} comp
 */
export function findBaseReplacementInCatalog(comp) {
  const cache = loadOfficialCache();
  const fp = String(comp.footprint || '').toUpperCase();
  const des = String(comp.designator || '').toUpperCase();
  const candidates = Object.values(cache.parts).filter((p) => p.libraryType === 'base');
  if (candidates.length === 0) return null;

  const sameFp = candidates.filter((p) => String(p.footprint || '').toUpperCase() === fp);
  const pool = sameFp.length > 0 ? sameFp : candidates;

  if (/^R\d+/.test(des)) {
    return pool.find((p) => p.designatorPrefix === 'R' && /10k|5\.1k|1k|4\.7k/i.test(p.value)) || pool.find((p) => p.designatorPrefix === 'R') || null;
  }
  if (/^C\d+/.test(des)) {
    return pool.find((p) => p.designatorPrefix === 'C' && /100nF|10uF/i.test(p.value)) || pool.find((p) => p.designatorPrefix === 'C') || null;
  }
  return null;
}
