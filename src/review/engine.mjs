import fs from 'node:fs';
import path from 'node:path';
import {
  closeSession,
  detectClient,
  formatValidate,
  invokeCode,
  openProject,
  queryMode,
} from '../cli/lceda-cli.mjs';
import { parseEprj3Project } from '../eprj3/parser.mjs';
import { auditProjectBom } from '../bom/jlc-smt.mjs';
import {
  DEFAULT_RULES,
  estimateIpc2221Ampacity,
  isGroundNet,
  isPowerNet,
  loadRulesConfig,
} from './rules-config.mjs';

function dist(x1, y1, x2, y2) {
  return Math.hypot(x2 - x1, y2 - y1);
}

function quantHalfMil(v) {
  return Math.round(v * 2) / 2;
}

function vKey(x, y) {
  return `${quantHalfMil(x)},${quantHalfMil(y)}`;
}

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i += 1) dp[i][0] = i;
  for (let j = 0; j <= n; j += 1) dp[0][j] = j;
  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

function pointToSegmentDist(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function segmentIntersectsRect(x1, y1, x2, y2, rect) {
  const minX = Math.min(x1, x2);
  const maxX = Math.max(x1, x2);
  const minY = Math.min(y1, y2);
  const maxY = Math.max(y1, y2);
  if (maxX < rect.minX || minX > rect.maxX || maxY < rect.minY || minY > rect.maxY) return false;
  if (x1 >= rect.minX && x1 <= rect.maxX && y1 >= rect.minY && y1 <= rect.maxY) return true;
  if (x2 >= rect.minX && x2 <= rect.maxX && y2 >= rect.minY && y2 <= rect.maxY) return true;
  // Sample along segment for diagonal intersections
  for (let k = 1; k < 12; k += 1) {
    const t = k / 12;
    const sx = x1 + (x2 - x1) * t;
    const sy = y1 + (y2 - y1) * t;
    if (sx >= rect.minX && sx <= rect.maxX && sy >= rect.minY && sy <= rect.maxY) return true;
  }
  return false;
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
  if (segmentIntersectsRect(x1, y1, x2, y2, box)) return 0;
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

function boxesOverlap(a, b, gap = 0) {
  return !(
    a.maxX + gap <= b.minX
    || b.maxX + gap <= a.minX
    || a.maxY + gap <= b.minY
    || b.maxY + gap <= a.minY
  );
}

function isCrystalComponent(comp) {
  const des = String(comp.designator || '').toUpperCase();
  const txt = `${comp.name || ''} ${comp.footprint || ''}`.toUpperCase();
  return /^(Y|X)\d+\b/.test(des) || /XTAL|CRYSTAL|HC-?49|3225|5032|2520|\d+MHZ|\d+KHZ/.test(txt);
}

function isTwoPadPassive(comp) {
  const des = String(comp.designator || '').toUpperCase();
  return /^(R|C|L)\d+\b/.test(des) && Array.isArray(comp.pads) && comp.pads.length === 2
    && comp.pads.every((p) => (p.holeDiameter || 0) === 0);
}

function checkFormat(project, { lenient = false } = {}) {
  const client = detectClient();
  if (!client.found) {
    return {
      executed: false,
      reason: 'lceda-pro executable not found; format validate skipped gracefully',
      findings: [{
        ruleId: 'FMT-001',
        severity: 'info',
        autoFixable: false,
        message: '未检测到本机 lceda-pro 客户端，已跳过官方 format validate（仍完成离线静态审查）。',
      }],
    };
  }

  const files = [
    ...project.schematics.map((s) => s.filePath),
    ...project.pcbs.map((p) => p.filePath),
  ].filter((f) => fs.existsSync(f));

  const findings = [];
  const fileResults = [];
  for (const filePath of files) {
    try {
      const res = formatValidate(filePath, { lenient });
      fileResults.push({ file: path.relative(project.projectPath, filePath), ok: res.ok, summary: res.summary });
      if (!res.ok) {
        findings.push({
          ruleId: 'FMT-001',
          severity: 'error',
          autoFixable: true,
          filePath,
          errorCount: res.summary?.error || 0,
          problems: res.problems.slice(0, 10),
          message: `文件 ${path.relative(project.projectPath, filePath)} 未通过严格 format validate（${res.summary?.error || 0} 个错误）。`,
        });
      }
    } catch (err) {
      findings.push({
        ruleId: 'FMT-001',
        severity: 'warning',
        autoFixable: false,
        filePath,
        message: `调用 format validate 异常: ${err.message}`,
      });
    }
  }
  return { executed: true, clientVersion: client.version, fileResults, findings };
}

function checkNativeDrc(project) {
  const client = detectClient();
  if (!client.found) {
    return {
      executed: false,
      reason: 'lceda-pro not found',
      findings: [{
        ruleId: 'DRC-001',
        severity: 'info',
        autoFixable: false,
        message: '未检测到本机 lceda-pro 客户端，已跳过 Headless 原生 DRC。',
      }],
    };
  }

  let mode = null;
  try {
    mode = queryMode({ bin: client.bin });
  } catch {
    mode = null;
  }
  if (mode === 'ONLINE') {
    return {
      executed: false,
      reason: 'client in ONLINE mode (local .eprj3 headless DRC runs in HALF_OFFLINE/OFFLINE; geometric PCB-006 clearance check remains active)',
      findings: [{
        ruleId: 'DRC-001',
        severity: 'info',
        autoFixable: false,
        message: '本机客户端当前处于全在线（ONLINE）模式，不干扰用户在线工程，已自动以本地确定性铜皮安全间距引擎（PCB-006）完成短路与线距核验。',
      }],
    };
  }

  let sessionId = null;
  try {
    const opened = openProject(project.indexFile, { headless: true });
    sessionId = opened.sessionId;
    const drcRes = invokeCode(
      sessionId,
      `const ready = await eda.dmt_Project.waitForReady(undefined, 15000);
if (!ready) return { skipped: true, reason: 'Project not ready in current client mode' };
const pcbs = await eda.dmt_Pcb.getAllPcbsInfo();
if (!pcbs || pcbs.length === 0) return { skipped: true, reason: 'No PCB in project' };
const tabId = await eda.dmt_EditorControl.openDocument(pcbs[0].uuid);
await eda.dmt_EditorControl.waitForDocumentReady(tabId, 10000);
const detailed = await eda.pcb_Drc.checkDetailed({ includeGroups: true });
return { skipped: false, tabId, drc: detailed };`,
      { timeout: 60000 },
    );

    if (drcRes?.skipped) {
      return { executed: false, reason: drcRes.reason, findings: [] };
    }

    const drc = drcRes?.drc || {};
    const findings = [];
    if (drc.state !== 'passed' || (drc.totalCount || 0) > 0) {
      findings.push({
        ruleId: 'DRC-001',
        severity: 'error',
        autoFixable: false,
        drcState: drc.state,
        totalCount: drc.totalCount,
        groups: drc.groups || [],
        violations: (drc.violations || []).slice(0, 20),
        message: `嘉立创EDA 原生 DRC 未通过：state=${drc.state}, violations=${drc.totalCount}`,
      });
    }
    return {
      executed: true,
      state: drc.state,
      totalCount: drc.totalCount || 0,
      groups: drc.groups || [],
      findings,
    };
  } catch (err) {
    return {
      executed: false,
      error: err.message,
      findings: [{
        ruleId: 'DRC-001',
        severity: 'warning',
        autoFixable: false,
        message: `Headless 原生 DRC 调用失败: ${err.message}`,
      }],
    };
  } finally {
    if (sessionId) {
      try {
        closeSession(sessionId, { destroy: true });
      } catch {
        // ignore close failure
      }
    }
  }
}

function checkSchematics(project, rules) {
  const findings = [];
  const allPowerAndNamedNets = new Set();
  const powerFlagNetSet = new Set();

  for (const s of project.schematics) {
    for (const pf of s.powerFlags) {
      const pfName = pf.globalNetName || pf.name;
      if (pfName) {
        allPowerAndNamedNets.add(pfName);
        powerFlagNetSet.add(pfName);
      }
    }
    for (const n of s.nets) {
      if (!n.name.startsWith('NET_ANON_') && n.pins.length >= 2) {
        allPowerAndNamedNets.add(n.name);
      }
    }
  }

  const seenDesignators = new Map();

  for (const s of project.schematics) {
    // SCH-001: Unconnected pins
    for (const up of s.unconnectedPins) {
      findings.push({
        ruleId: 'SCH-001',
        severity: 'error',
        autoFixable: false,
        sheet: s.title,
        designator: up.designator,
        pinNumber: up.pinNumber,
        pinName: up.pinName,
        x: up.x,
        y: up.y,
        message: `原理图 [${s.title}] 引脚 ${up.designator}.${up.pinNumber}(${up.pinName}) 在 (${up.x}, ${up.y}) 处于悬空未连接状态（若有意悬空请显式标为非连接）。`,
      });
    }

    // SCH-002: Single-pin isolated named nets (possible net typo like GNDD vs GND)
    for (const n of s.nets) {
      if (n.name.startsWith('NET_ANON_') || /^NC_/i.test(n.name)) continue;
      const isKnownRail = isPowerNet(n.name, rules) || isGroundNet(n.name, rules) || powerFlagNetSet.has(n.name);
      if (n.pins.length === 1 && n.explicitNames.length > 0 && !isKnownRail) {
        const hasSameNetElsewhere = project.schematics.some((other) =>
          other.nets.some((on) => on !== n && on.name === n.name),
        );
        if (!hasSameNetElsewhere) {
          let suggestedNet = null;
          let bestDist = Infinity;
          for (const candidate of allPowerAndNamedNets) {
            if (candidate === n.name) continue;
            const d = levenshtein(n.name.toUpperCase(), candidate.toUpperCase());
            if (d <= 1 && d < bestDist) {
              bestDist = d;
              suggestedNet = candidate;
            }
          }
          findings.push({
            ruleId: 'SCH-002',
            severity: suggestedNet ? 'error' : 'warning',
            autoFixable: Boolean(suggestedNet),
            sheet: s.title,
            netName: n.name,
            suggestedNet,
            pins: n.pins,
            message: suggestedNet
              ? `原理图 [${s.title}] 网络 "${n.name}" 仅连接单引脚 ${n.pins[0].designator}.${n.pins[0].pinNumber}，疑似 "${suggestedNet}" 拼写错误。`
              : `原理图 [${s.title}] 命名网络 "${n.name}" 仅连接单引脚 ${n.pins[0].designator}.${n.pins[0].pinNumber}（孤立单点网络）。`,
          });
        }
      }
    }

    // SCH-003: Unassigned (?) or duplicate designators
    for (const c of s.components) {
      const des = c.designator || '';
      if (!des || des.includes('?')) {
        findings.push({
          ruleId: 'SCH-003',
          severity: 'error',
          autoFixable: true,
          sheet: s.title,
          componentId: c.id,
          designator: des || '(空)',
          name: c.name,
          message: `原理图 [${s.title}] 器件 ${c.name} (${c.id}) 位号未分配 ("${des || '空'}")。`,
        });
      } else {
        if (!seenDesignators.has(des)) seenDesignators.set(des, []);
        seenDesignators.get(des).push({ sheet: s.title, id: c.id, name: c.name });
      }
    }
  }

  for (const [des, entries] of seenDesignators.entries()) {
    if (entries.length > 1) {
      findings.push({
        ruleId: 'SCH-003',
        severity: 'error',
        autoFixable: false,
        designator: des,
        entries,
        message: `原理图存在重复位号 ${des}（共出现 ${entries.length} 次）。`,
      });
    }
  }

  // SCH-004: Schematic <-> PCB component parity
  if (project.pcbs.length > 0 && project.schematics.length > 0) {
    const schDesSet = new Set(
      project.schematics.flatMap((s) => s.components.map((c) => c.designator).filter((d) => d && !d.includes('?'))),
    );
    const pcbDesSet = new Set(
      project.pcbs.flatMap((p) => p.components.map((c) => c.designator).filter((d) => d && !d.includes('?'))),
    );
    for (const d of schDesSet) {
      if (!pcbDesSet.has(d)) {
        findings.push({
          ruleId: 'SCH-004',
          severity: 'warning',
          autoFixable: false,
          designator: d,
          message: `原理图器件 ${d} 未同步到 PCB 中（原理图与 PCB 网表/器件不一致）。`,
        });
      }
    }
    for (const d of pcbDesSet) {
      if (!schDesSet.has(d)) {
        findings.push({
          ruleId: 'SCH-004',
          severity: 'warning',
          autoFixable: false,
          designator: d,
          message: `PCB 器件 ${d} 在原理图中不存在。`,
        });
      }
    }
  }

  return findings;
}

function checkPcbs(project, rules) {
  const findings = [];
  const metrics = {
    trackCount: 0,
    viaCount: 0,
    microSegmentCount: 0,
    rightAngleCount: 0,
    acuteCornerCount: 0,
    widthJumpCount: 0,
    rclUnderTraceCount: 0,
    collisionCount: 0,
    powerBottleneckCount: 0,
    missingXtalKeepoutCount: 0,
  };

  for (const pcb of project.pcbs) {
    metrics.trackCount += pcb.tracks.length;
    metrics.viaCount += pcb.vias.length;

    // 1. PCB-001: Degenerate / micro-segments (< minSegmentMil)
    for (const t of pcb.tracks) {
      const len = dist(t.startX, t.startY, t.endX, t.endY);
      if (len < rules.minSegmentMil) {
        metrics.microSegmentCount += 1;
        findings.push({
          ruleId: 'PCB-001',
          severity: 'error',
          autoFixable: true,
          pcbTitle: pcb.title,
          trackId: t.id,
          net: t.net,
          layerId: t.layerId,
          lengthMil: Math.round(len * 100) / 100,
          x: t.startX,
          y: t.startY,
          message: `PCB [${pcb.title}] 网络 ${t.net || '(无名)'} 存在退化微段 ${t.id}（长 ${len.toFixed(2)} mil < ${rules.minSegmentMil} mil），坐标 (${t.startX}, ${t.startY})。`,
        });
      }
    }

    // Build vertex graph per (layerId, net)
    const graph = new Map(); // key: `${layerId}:${net}:${vKey}`
    const allPads = pcb.components.flatMap((c) => c.pads || []);

    const isPadOrViaVertex = (layerId, vx, vy) => {
      for (const p of allPads) {
        if (p.layerId !== 12 && p.layerId !== layerId) continue;
        const r = Math.max(p.width || 0, p.height || 0) * 0.5 + 2;
        if (dist(vx, vy, p.x, p.y) <= r) return true;
      }
      for (const v of pcb.vias) {
        if (dist(vx, vy, v.x, v.y) <= (v.viaDiameter || 24) * 0.5 + 2) return true;
      }
      return false;
    };

    for (const t of pcb.tracks) {
      const len = dist(t.startX, t.startY, t.endX, t.endY);
      if (len < rules.minSegmentMil) continue;
      const prefix = `${t.layerId}\u0000${t.net}\u0000`;
      const k1 = prefix + vKey(t.startX, t.startY);
      const k2 = prefix + vKey(t.endX, t.endY);
      if (!graph.has(k1)) graph.set(k1, { layerId: t.layerId, net: t.net, x: t.startX, y: t.startY, edges: [] });
      if (!graph.has(k2)) graph.set(k2, { layerId: t.layerId, net: t.net, x: t.endX, y: t.endY, edges: [] });
      graph.get(k1).edges.push({ track: t, ox: t.endX, oy: t.endY, len });
      graph.get(k2).edges.push({ track: t, ox: t.startX, oy: t.startY, len });
    }

    // 2. PCB-002 (90° & <125° corners) & PCB-003 (mid-branch width jump)
    for (const node of graph.values()) {
      if (node.edges.length !== 2) continue;
      if (isPadOrViaVertex(node.layerId, node.x, node.y)) continue;

      const [e1, e2] = node.edges;
      if (e1.track.id === e2.track.id) continue;

      const u1x = (e1.ox - node.x) / e1.len;
      const u1y = (e1.oy - node.y) / e1.len;
      const u2x = (e2.ox - node.x) / e2.len;
      const u2y = (e2.oy - node.y) / e2.len;
      const dot = Math.max(-1, Math.min(1, u1x * u2x + u1y * u2y));
      const angleDeg = Math.round((Math.acos(dot) * 180) / Math.PI * 10) / 10;

      const isRightAngle = angleDeg >= rules.rightAngleMinDeg && angleDeg <= rules.rightAngleMaxDeg;
      if (angleDeg < rules.minCornerAngleDeg) {
        if (isRightAngle) metrics.rightAngleCount += 1;
        else metrics.acuteCornerCount += 1;
        findings.push({
          ruleId: 'PCB-002',
          severity: isRightAngle ? 'warning' : 'error',
          autoFixable: isRightAngle,
          pcbTitle: pcb.title,
          net: node.net,
          layerId: node.layerId,
          x: node.x,
          y: node.y,
          angleDeg,
          trackIds: [e1.track.id, e2.track.id],
          message: `PCB [${pcb.title}] 网络 ${node.net || '(无名)'} 在 (${node.x}, ${node.y}) 存在 ${angleDeg}° ${isRightAngle ? '直角' : '锐角/折返'}拐点（${e1.track.id} ↔ ${e2.track.id}，要求 ≥ ${rules.minCornerAngleDeg}°）。`,
        });
      }

      if (Math.abs((e1.track.width || 0) - (e2.track.width || 0)) > 0.25) {
        metrics.widthJumpCount += 1;
        findings.push({
          ruleId: 'PCB-003',
          severity: 'warning',
          autoFixable: true,
          pcbTitle: pcb.title,
          net: node.net,
          layerId: node.layerId,
          x: node.x,
          y: node.y,
          widths: [e1.track.width, e2.track.width],
          trackIds: [e1.track.id, e2.track.id],
          message: `PCB [${pcb.title}] 网络 ${node.net || '(无名)'} 在 (${node.x}, ${node.y}) 发生中途线宽突变（${e1.track.width} mil → ${e2.track.width} mil）。`,
        });
      }
    }

    // 3. PCB-004: Tracks or vias under 2-pad SMD R/C/L body on component surface layer
    for (const comp of pcb.components) {
      if (!isTwoPadPassive(comp)) continue;
      const [p1, p2] = comp.pads;
      const span = dist(p1.x, p1.y, p2.x, p2.y);
      if (span < 12) continue;

      const cx = (p1.x + p2.x) / 2;
      const cy = (p1.y + p2.y) / 2;
      const innerHalfW = Math.max(4, span * 0.5 - Math.max(p1.width, p1.height) * 0.45);
      const innerHalfH = Math.max(6, Math.min(p1.width, p1.height) * 0.4);
      const isHoriz = Math.abs(p1.x - p2.x) >= Math.abs(p1.y - p2.y);
      const keepRect = {
        minX: cx - (isHoriz ? innerHalfW : innerHalfH),
        maxX: cx + (isHoriz ? innerHalfW : innerHalfH),
        minY: cy - (isHoriz ? innerHalfH : innerHalfW),
        maxY: cy + (isHoriz ? innerHalfH : innerHalfW),
      };

      for (const v of pcb.vias) {
        if (v.x >= keepRect.minX && v.x <= keepRect.maxX && v.y >= keepRect.minY && v.y <= keepRect.maxY) {
          metrics.rclUnderTraceCount += 1;
          findings.push({
            ruleId: 'PCB-004',
            severity: 'error',
            autoFixable: false,
            pcbTitle: pcb.title,
            designator: comp.designator,
            viaId: v.id,
            x: v.x,
            y: v.y,
            message: `PCB [${pcb.title}] 阻容感 ${comp.designator} 本体下方禁止放过孔（过孔 ${v.id} 位于 (${v.x}, ${v.y})）。`,
          });
        }
      }

      for (const t of pcb.tracks) {
        if (t.layerId !== comp.layerId) continue;
        // Skip tracks belonging solely to connecting one of the component's own two pads directly from outside
        const touchesP1 = dist(t.startX, t.startY, p1.x, p1.y) <= 6 || dist(t.endX, t.endY, p1.x, p1.y) <= 6;
        const touchesP2 = dist(t.startX, t.startY, p2.x, p2.y) <= 6 || dist(t.endX, t.endY, p2.x, p2.y) <= 6;
        if ((touchesP1 || touchesP2) && !(touchesP1 && touchesP2)) {
          // Only flag if the track actually crosses the midpoint between the two pads
          if (pointToSegmentDist(cx, cy, t.startX, t.startY, t.endX, t.endY) > 4) continue;
        }
        if (segmentIntersectsRect(t.startX, t.startY, t.endX, t.endY, keepRect)) {
          metrics.rclUnderTraceCount += 1;
          findings.push({
            ruleId: 'PCB-004',
            severity: 'error',
            autoFixable: false,
            pcbTitle: pcb.title,
            designator: comp.designator,
            trackId: t.id,
            net: t.net,
            layerId: t.layerId,
            message: `PCB [${pcb.title}] 走线 ${t.id}(${t.net}) 在同侧表层穿行阻容感 ${comp.designator} 本体两焊盘之间。`,
          });
        }
      }
    }

    // 4. PCB-005: Same-side component body overlap & board edge overhang
    for (let i = 0; i < pcb.components.length; i += 1) {
      const a = pcb.components[i];
      if (!a.bodyBounds) continue;

      if (pcb.boardOutline) {
        const bo = pcb.boardOutline;
        const margin = rules.minEdgeClearanceMil;
        if (
          a.bodyBounds.minX < bo.minX + margin
          || a.bodyBounds.maxX > bo.maxX - margin
          || a.bodyBounds.minY < bo.minY + margin
          || a.bodyBounds.maxY > bo.maxY - margin
        ) {
          // Allow connectors (USB/Type-C/headers) near edge unless protruding past board bounds except intentional overhang
          const outside =
            a.bodyBounds.minX < bo.minX - 5
            || a.bodyBounds.maxX > bo.maxX + 5
            || a.bodyBounds.minY < bo.minY - 5
            || a.bodyBounds.maxY > bo.maxY + 5;
          if (outside) {
            metrics.collisionCount += 1;
            findings.push({
              ruleId: 'PCB-005',
              severity: 'error',
              autoFixable: false,
              pcbTitle: pcb.title,
              designator: a.designator,
              bodyBounds: a.bodyBounds,
              boardOutline: { minX: bo.minX, minY: bo.minY, maxX: bo.maxX, maxY: bo.maxY },
              message: `PCB [${pcb.title}] 器件 ${a.designator} 实体超出板框边界（需人工确认结构位置）。`,
            });
          }
        }
      }

      for (let j = i + 1; j < pcb.components.length; j += 1) {
        const b = pcb.components[j];
        if (!b.bodyBounds || a.layerId !== b.layerId) continue;
        if (boxesOverlap(a.bodyBounds, b.bodyBounds, rules.minComponentGapMil)) {
          metrics.collisionCount += 1;
          findings.push({
            ruleId: 'PCB-005',
            severity: 'error',
            autoFixable: false,
            pcbTitle: pcb.title,
            designators: [a.designator, b.designator],
            layerId: a.layerId,
            boundsA: a.bodyBounds,
            boundsB: b.bodyBounds,
            message: `PCB [${pcb.title}] 同面器件 ${a.designator} 与 ${b.designator} 实体碰撞或间距不足 ${rules.minComponentGapMil} mil（禁止盲修，需人工调整布局）。`,
          });
        }
      }
    }

    // 5. PWR-001: Power rail bottleneck width & IPC-2221 ampacity
    const tracksByNet = new Map();
    for (const t of pcb.tracks) {
      if (!t.net) continue;
      if (!tracksByNet.has(t.net)) tracksByNet.set(t.net, []);
      tracksByNet.get(t.net).push(t);
    }
    for (const [net, netTracks] of tracksByNet.entries()) {
      if (!isPowerNet(net, rules) && !isGroundNet(net, rules)) continue;
      const minW = Math.min(...netTracks.map((t) => t.width || 0));
      const amps = estimateIpc2221Ampacity(minW, rules.copperThicknessOz, rules.tempRiseC);
      if (isPowerNet(net, rules) && minW < rules.minPowerWidthMil) {
        metrics.powerBottleneckCount += 1;
        findings.push({
          ruleId: 'PWR-001',
          severity: 'warning',
          autoFixable: true,
          pcbTitle: pcb.title,
          net,
          minWidthMil: minW,
          targetWidthMil: rules.minPowerWidthMil,
          estimatedAmpacityA: amps,
          trackIds: netTracks.filter((t) => (t.width || 0) < rules.minPowerWidthMil).map((t) => t.id),
          message: `PCB [${pcb.title}] 电源网络 ${net} 最窄瓶颈线宽仅 ${minW} mil（1oz 温升10℃ 载流约 ${amps}A），低于规范 ${rules.minPowerWidthMil} mil。`,
        });
      }
    }

    // 6. XTAL-001: Crystal missing NO_POURS copper keepout REGION
    for (const comp of pcb.components) {
      if (!isCrystalComponent(comp)) continue;
      const bounds = comp.bodyBounds || { minX: comp.x - 60, maxX: comp.x + 60, minY: comp.y - 60, maxY: comp.y + 60 };
      const hasKeepout = pcb.regions.some(
        (r) =>
          r.regionType === 'PROHIBIT'
          && Array.isArray(r.prohibitType)
          && r.prohibitType.includes('COPPER')
          && (r.layerId === comp.layerId || r.layerId === 1)
          && r.bounds
          && boxesOverlap(bounds, r.bounds, 0),
      );
      if (!hasKeepout) {
        metrics.missingXtalKeepoutCount += 1;
        findings.push({
          ruleId: 'XTAL-001',
          severity: 'error',
          autoFixable: true,
          pcbTitle: pcb.title,
          designator: comp.designator,
          layerId: comp.layerId,
          bodyBounds: bounds,
          message: `PCB [${pcb.title}] 晶振 ${comp.designator} 周围缺少真实 NO_POURS（prohibitType=["COPPER","FILL"]）禁铺铜区。`,
        });
      }
    }

    // 7. PCB-006: Deterministic different-net copper clearance & short-circuit check
    const minClr = rules.minClearanceMil || 6;
    metrics.clearanceViolations = metrics.clearanceViolations || 0;
    for (let i = 0; i < pcb.tracks.length; i += 1) {
      const a = pcb.tracks[i];
      for (let j = i + 1; j < pcb.tracks.length; j += 1) {
        const b = pcb.tracks[j];
        if (a.layerId !== b.layerId || a.net === b.net) continue;
        const edgeDist =
          segmentToSegmentDist(a.startX, a.startY, a.endX, a.endY, b.startX, b.startY, b.endX, b.endY)
          - ((a.width || 0) + (b.width || 0)) / 2;
        if (edgeDist < minClr) {
          metrics.clearanceViolations += 1;
          findings.push({
            ruleId: 'PCB-006',
            severity: 'error',
            autoFixable: false,
            pcbTitle: pcb.title,
            layerId: a.layerId,
            nets: [a.net, b.net],
            clearanceMil: Math.round(edgeDist * 100) / 100,
            message: `PCB [${pcb.title}] 不同网络走线 ${a.net || '(空)'} 与 ${b.net || '(空)'} 在层 ${a.layerId} 安全间距不足（实测 ${edgeDist.toFixed(2)} mil < ${minClr} mil）。`,
          });
        }
      }

      for (const comp of pcb.components) {
        for (const pad of comp.pads || []) {
          if (pad.layerId !== 12 && pad.layerId !== a.layerId) continue;
          if ((pad.net || '') === (a.net || '')) continue;
          const pw = (pad.width || 20) / 2;
          const ph = (pad.height || 20) / 2;
          const padBox = { minX: pad.x - pw, maxX: pad.x + pw, minY: pad.y - ph, maxY: pad.y + ph };
          const edgeDist = segmentToBoxDist(a.startX, a.startY, a.endX, a.endY, padBox) - (a.width || 0) / 2;
          if (edgeDist < minClr) {
            metrics.clearanceViolations += 1;
            findings.push({
              ruleId: 'PCB-006',
              severity: 'error',
              autoFixable: false,
              pcbTitle: pcb.title,
              layerId: a.layerId,
              designator: comp.designator,
              padNum: pad.num,
              nets: [a.net, pad.net],
              clearanceMil: Math.round(edgeDist * 100) / 100,
              message: `PCB [${pcb.title}] 走线 ${a.net || '(空)'} 与器件 ${comp.designator}.${pad.num}(${pad.net || '空'}) 间距不足（${edgeDist.toFixed(2)} mil < ${minClr} mil）。`,
            });
          }
        }
      }

      for (const v of pcb.vias) {
        if ((v.net || '') === (a.net || '')) continue;
        const edgeDist =
          pointToSegmentDist(v.x, v.y, a.startX, a.startY, a.endX, a.endY)
          - ((v.viaDiameter || 24) + (a.width || 0)) / 2;
        if (edgeDist < minClr) {
          metrics.clearanceViolations += 1;
          findings.push({
            ruleId: 'PCB-006',
            severity: 'error',
            autoFixable: false,
            pcbTitle: pcb.title,
            layerId: a.layerId,
            viaId: v.id,
            nets: [a.net, v.net],
            clearanceMil: Math.round(edgeDist * 100) / 100,
            message: `PCB [${pcb.title}] 过孔 ${v.id}(${v.net}) 与不同网络走线 ${a.net} 间距不足（${edgeDist.toFixed(2)} mil < ${minClr} mil）。`,
          });
        }
      }
    }
  }

  return { findings, metrics };
}

/**
 * Run a comprehensive production-grade Design Review & DFM audit on any `.eprj3` project.
 * @param {string} targetPath
 * @param {{ onlineBom?: boolean, nativeDrc?: boolean, lenientFormat?: boolean, rulesPath?: string }} [options]
 */
export async function reviewProject(
  targetPath,
  { onlineBom = false, nativeDrc = false, lenientFormat = false, rulesPath } = {},
) {
  const rules = loadRulesConfig(rulesPath);
  const project = parseEprj3Project(targetPath);

  const formatReport = checkFormat(project, { lenient: lenientFormat });
  const drcReport = nativeDrc ? checkNativeDrc(project) : { executed: false, reason: 'nativeDrc disabled', findings: [] };
  const schFindings = checkSchematics(project, rules);
  const pcbCheck = checkPcbs(project, rules);
  const bomReport = await auditProjectBom(project, { online: onlineBom });

  const allFindings = [
    ...formatReport.findings,
    ...drcReport.findings,
    ...schFindings,
    ...pcbCheck.findings,
    ...bomReport.findings,
  ];

  const counts = {
    total: allFindings.length,
    error: allFindings.filter((f) => f.severity === 'error').length,
    warning: allFindings.filter((f) => f.severity === 'warning').length,
    info: allFindings.filter((f) => f.severity === 'info').length,
    autoFixable: allFindings.filter((f) => f.autoFixable).length,
    manualRequired: allFindings.filter((f) => !f.autoFixable && f.severity !== 'info').length,
  };

  return {
    projectName: project.name,
    projectPath: project.projectPath,
    summary: project.summary,
    counts,
    passed: counts.error === 0 && counts.warning === 0,
    productionGatePassed: counts.error === 0,
    formatReport,
    drcReport,
    pcbMetrics: pcbCheck.metrics,
    bomReport,
    findings: allFindings,
    rules,
  };
}

/**
 * Format a review report as readable Chinese Markdown.
 * @param {Awaited<ReturnType<typeof reviewProject>>} report
 * @returns {string}
 */
export function formatReviewMarkdown(report) {
  const lines = [
    `# JLC-Forge 产线级 Design Review 报告 — ${report.projectName}`,
    '',
    `- **工程路径**: \`${report.projectPath}\``,
    `- **格式校验 (\`format validate\`)**: ${report.formatReport.executed ? '已执行' : `跳过 (${report.formatReport.reason})`}`,
    `- **原生 DRC (\`eda.pcb_Drc\`)**: ${report.drcReport.executed ? `state=${report.drcReport.state}, violations=${report.drcReport.totalCount}` : `未启用/跳过 (${report.drcReport.reason})`}`,
    `- **SMT 实时库存核验**: ${report.bomReport.onlineChecked ? `已核验 ${report.bomReport.onlineCheckedCount} 项，基础库 ${report.bomReport.baseCount}，优选库 ${report.bomReport.preferredCount}，收费扩展库 ${report.bomReport.extendedFeeCount}，估算单板料费约 $${report.bomReport.estimatedUnitCostUsd} (≈ ¥${report.bomReport.estimatedUnitCostRmb})` : '离线跳过 / 无有效 C 编号'}`,
    `- **问题统计**: 总计 **${report.counts.total}**（Error: **${report.counts.error}**, Warning: **${report.counts.warning}**, 可自动修复: **${report.counts.autoFixable}**, 需人工介入: **${report.counts.manualRequired}**）`,
    '',
    '## 检出明细',
    '',
  ];

  if (report.findings.length === 0) {
    lines.push('✅ 全部检查项通过，0 错误 0 警告！');
  } else {
    lines.push('| 规则 | 级别 | 可自动修复 | 说明 |');
    lines.push('| :--- | :---: | :---: | :--- |');
    for (const f of report.findings) {
      lines.push(`| \`${f.ruleId}\` | ${f.severity} | ${f.autoFixable ? '✅ 是' : '⛔ 否'} | ${f.message.replace(/\|/g, '\\|')} |`);
    }
  }
  lines.push('');
  return lines.join('\n');
}
