import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const JLCPCB_SMT_URL = 'https://jlcpcb.com/api/overseas-pcb-order/v1/shoppingCart/smtGood/selectSmtComponentList';
const USD_TO_RMB_APPROX = 6.3;
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;

function resolveCacheDir() {
  if (process.platform === 'win32' && fs.existsSync('D:\\')) {
    const dir = 'D:\\CodexData\\cache\\jlc-forge-smt';
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }
  const dir = path.join(os.tmpdir(), 'jlc-forge-smt-cache');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function sanitizeKey(k) {
  return String(k).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64);
}

function pickUnitPriceUsd(item) {
  const prices = Array.isArray(item?.componentPrices) ? item.componentPrices : [];
  if (prices.length === 0) return item?.initialPrice ?? null;
  const tier1 = prices.find((p) => p.startNumber === 1) || prices[0];
  return typeof tier1?.productPrice === 'number' ? tier1.productPrice : null;
}

function summarizeSmtItem(raw) {
  const unitPriceUsd = pickUnitPriceUsd(raw);
  return {
    componentCode: raw.componentCode,
    componentName: raw.componentName || raw.erpComponentName || '',
    erpComponentName: raw.erpComponentName || '',
    specification: raw.componentSpecificationEn || '',
    libraryType: raw.componentLibraryType || 'unknown', // 'base' | 'expand'
    preferredComponentFlag: Boolean(raw.preferredComponentFlag),
    stockCount: Number(raw.stockCount ?? 0),
    canPresaleNumber: Number(raw.canPresaleNumber ?? 0),
    unitPriceUsd,
    unitPriceRmbApprox: unitPriceUsd !== null ? Math.round(unitPriceUsd * USD_TO_RMB_APPROX * 10000) / 10000 : null,
    leastPatchNumber: raw.leastPatchNumber ?? null,
    datasheetUrl: raw.dataManualUrl || null,
  };
}

/**
 * Query JLCPCB public SMT component list API with disk caching on D:\CodexData\cache.
 * Never attempts to bypass CAPTCHAs; degrades cleanly when offline.
 * @param {string} keyword
 * @param {{ online?: boolean, pageSize?: number, timeoutMs?: number, useCache?: boolean }} [options]
 */
export async function querySmtComponent(
  keyword,
  { online = true, pageSize = 10, timeoutMs = 8000, useCache = true } = {},
) {
  const trimmed = String(keyword || '').trim();
  if (!trimmed) {
    return { ok: false, source: 'invalid', items: [], error: 'Empty search keyword' };
  }

  const cacheDir = resolveCacheDir();
  const cacheFile = path.join(cacheDir, `${sanitizeKey(trimmed)}.json`);

  if (useCache && fs.existsSync(cacheFile)) {
    try {
      const cached = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      if (Date.now() - cached.fetchedAt < CACHE_TTL_MS && Array.isArray(cached.items)) {
        return { ok: true, source: 'cache', items: cached.items };
      }
    } catch {
      // ignore corrupted cache
    }
  }

  if (!online) {
    return { ok: false, source: 'offline', items: [], error: 'Offline mode enabled and no valid cache hit' };
  }

  try {
    const resp = await fetch(JLCPCB_SMT_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        keyword: trimmed,
        pageSize,
        currentPage: 1,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!resp.ok) {
      return { ok: false, source: 'http-error', items: [], error: `HTTP ${resp.status}` };
    }

    const payload = await resp.json();
    const list = payload?.data?.componentPageInfo?.list;
    if (!Array.isArray(list)) {
      return { ok: false, source: 'unexpected-response', items: [], error: 'Missing componentPageInfo.list' };
    }

    const items = list.map(summarizeSmtItem);
    if (useCache) {
      try {
        fs.writeFileSync(cacheFile, JSON.stringify({ keyword: trimmed, fetchedAt: Date.now(), items }, null, 2), 'utf8');
      } catch {
        // ignore cache write errors
      }
    }
    return { ok: true, source: 'live', items };
  } catch (err) {
    return { ok: false, source: 'network-error', items: [], error: err.message };
  }
}

function isThroughHoleComponent(comp) {
  return Array.isArray(comp.pads) && comp.pads.some((p) => (p.holeDiameter || 0) > 0);
}

function isPassiveSmd(comp) {
  const des = String(comp.designator || '').toUpperCase();
  const fp = String(comp.footprint || '').toUpperCase();
  if (!/^(R|C|L|LED)\d+/.test(des)) return false;
  return /(0201|0402|0603|0805|1206)/.test(fp);
}

/**
 * Audit a parsed `.eprj3` project's BOM against placeholder rules and optional live JLCPCB SMT stock.
 * @param {ReturnType<import('../eprj3/parser.mjs').parseEprj3Project>} project
 * @param {{ online?: boolean }} [options]
 */
export async function auditProjectBom(project, { online = true } = {}) {
  const pcbComps = project.pcbs.flatMap((p) => p.components || []);
  const schComps = project.schematics.flatMap((s) => s.components || []);

  const schByDes = new Map();
  for (const sc of schComps) {
    if (sc.designator) schByDes.set(sc.designator, sc);
  }

  const allComps = pcbComps.length > 0 ? pcbComps : schComps;
  const groups = new Map();

  for (const c of allComps) {
    const des = c.designator || '';
    if (/^TP\d+/i.test(des)) continue; // Test points do not require BOM stock
    const schMatch = schByDes.get(des);
    const lcscPart = (c.lcscPart || schMatch?.lcscPart || '').trim().toUpperCase();
    const key = `${lcscPart || 'NO_LCSC'}::${c.name || ''}::${c.footprint || ''}`;

    if (!groups.has(key)) {
      groups.set(key, {
        lcscPart: lcscPart || null,
        name: c.name || '',
        footprint: c.footprint || '',
        designators: [],
        throughHole: isThroughHoleComponent(c),
        passiveSmd: isPassiveSmd(c),
      });
    }
    groups.get(key).designators.push(des || c.id);
  }

  const lines = [];
  const findings = [];
  let onlineCheckedCount = 0;
  let baseCount = 0;
  let preferredCount = 0;
  let extendedFeeCount = 0;
  let estimatedUnitCostUsd = 0;

  for (const g of groups.values()) {
    const line = {
      ...g,
      quantity: g.designators.length,
      smt: null,
      status: 'OK',
      smtAdvice: g.throughHole ? '直插件建议 SMT 下单设为不贴片（DNP）买散料手焊以省人工插件费' : null,
    };

    if (!g.lcscPart) {
      line.status = 'MISSING_LCSC';
      findings.push({
        ruleId: 'BOM-001',
        severity: 'warning',
        autoFixable: false,
        designators: g.designators,
        message: `器件 ${g.designators.join(', ')} (${g.name || g.footprint}) 缺少立创商城 C 编号，无法核验 SMT 实时库存。`,
      });
      lines.push(line);
      continue;
    }

    if (/^C99000\d+$/i.test(g.lcscPart)) {
      line.status = 'PLACEHOLDER_LCSC';
      findings.push({
        ruleId: 'BOM-001',
        severity: 'error',
        autoFixable: false,
        designators: g.designators,
        lcscPart: g.lcscPart,
        message: `器件 ${g.designators.join(', ')} 使用非商城占位编号 ${g.lcscPart}，严禁直接下单 SMT。`,
      });
      lines.push(line);
      continue;
    }

    const q = await querySmtComponent(g.lcscPart, { online });
    if (q.ok) {
      onlineCheckedCount += 1;
      const exact = q.items.find((it) => it.componentCode?.toUpperCase() === g.lcscPart) || q.items[0] || null;
      if (!exact) {
        line.status = 'NOT_IN_SMT_CATALOG';
        findings.push({
          ruleId: 'BOM-001',
          severity: 'warning',
          autoFixable: false,
          designators: g.designators,
          lcscPart: g.lcscPart,
          message: `立创公共 SMT 库未检索到料号 ${g.lcscPart}（${g.designators.join(', ')}），可能不支持贴片或需确认停产。`,
        });
      } else {
        line.smt = { ...exact, source: q.source };
        if (exact.libraryType === 'base') baseCount += 1;
        else if (exact.preferredComponentFlag) preferredCount += 1;
        else if (!g.throughHole) extendedFeeCount += 1;

        if (exact.unitPriceUsd !== null && !g.throughHole) {
          estimatedUnitCostUsd += exact.unitPriceUsd * g.quantity;
        }

        if (exact.stockCount <= 0 && exact.canPresaleNumber <= 0) {
          line.status = 'OUT_OF_STOCK';
          findings.push({
            ruleId: 'BOM-001',
            severity: 'error',
            autoFixable: false,
            designators: g.designators,
            lcscPart: g.lcscPart,
            message: `料号 ${g.lcscPart}（${g.designators.join(', ')}）嘉立创公共 SMT 现货与预售余量均为 0，需替换有库存替代料。`,
          });
        } else if (g.passiveSmd && exact.libraryType !== 'base' && !exact.preferredComponentFlag) {
          line.status = 'NON_BASE_PASSIVE';
          findings.push({
            ruleId: 'BOM-001',
            severity: 'info',
            autoFixable: false,
            designators: g.designators,
            lcscPart: g.lcscPart,
            message: `阻容感器件 ${g.designators.join(', ')} (${g.lcscPart}) 为扩展库收费料（libraryType=${exact.libraryType}），建议合并为立创基础库常用料免换料费。`,
          });
        }
      }
    } else {
      line.status = 'SMT_CHECK_SKIPPED';
      line.smtCheckError = q.error;
    }

    lines.push(line);
  }

  return {
    onlineChecked: onlineCheckedCount > 0,
    onlineCheckedCount,
    totalUniqueParts: lines.length,
    totalPlacements: lines.reduce((n, l) => n + l.quantity, 0),
    baseCount,
    preferredCount,
    extendedFeeCount,
    estimatedUnitCostUsd: Math.round(estimatedUnitCostUsd * 10000) / 10000,
    estimatedUnitCostRmb: Math.round(estimatedUnitCostUsd * USD_TO_RMB_APPROX * 10000) / 10000,
    lines,
    findings,
  };
}
