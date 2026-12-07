import fs from 'node:fs';
import { parseEprj3Project, parseLogText } from '../eprj3/parser.mjs';
import {
  formatRecord,
  hex16,
  readRawLines,
  tombstoneRecord,
  transactionalModifyProject,
  upgradeLegacySchemaDefaults,
  writeRawLines,
} from '../eprj3/writer.mjs';
import { formatReviewMarkdown, reviewProject } from '../review/engine.mjs';
import { DEFAULT_RULES, isPowerNet } from '../review/rules-config.mjs';

function round2(n) {
  return Math.round(n * 100) / 100;
}

function samePoint(ax, ay, bx, by, tol = 1.0) {
  return Math.hypot(ax - bx, ay - by) <= tol;
}

function getMainDocAtomRecords(filePath) {
  const lines = readRawLines(filePath);
  const { docs } = parseLogText(lines.join('\n'));
  if (docs.length === 0) throw new Error(`Empty V3 document: ${filePath}`);
  const mainDoc = docs[docs.length - 1];
  return { lines, mainDoc };
}

/**
 * Perform transactional in-place auto-repair on a `.eprj3` project and verify before/after.
 * Unsafe mechanical/connectivity issues (e.g. component overlap, open dangling pins) are never blindly altered.
 * @param {string} targetPath
 * @param {{ onlineBom?: boolean, nativeDrc?: boolean, fixNetTypos?: boolean, rulesPath?: string, strictFormat?: boolean }} [options]
 */
export async function repairProject(
  targetPath,
  { onlineBom = false, nativeDrc = false, fixNetTypos = true, rulesPath, strictFormat = true } = {},
) {
  const before = await reviewProject(targetPath, {
    onlineBom,
    nativeDrc: false,
    lenientFormat: !strictFormat,
    rulesPath,
  });

  const actions = [];
  const blockedForManualReview = before.findings.filter((f) => !f.autoFixable && f.severity !== 'info');

  await transactionalModifyProject(
    targetPath,
    async ({ projectDir }) => {
      const proj = parseEprj3Project(projectDir);
      const modifiedFiles = new Set();

      // 1. Upgrade legacy missing schema defaults if present (FMT-001)
      for (const s of proj.schematics) {
        const up = upgradeLegacySchemaDefaults(s.filePath);
        if (up.changed) {
          modifiedFiles.add(s.filePath);
          actions.push({ action: 'FIX-SCHEMA-UPGRADE', file: s.title, details: up.fixes });
        }
      }
      for (const p of proj.pcbs) {
        const up = upgradeLegacySchemaDefaults(p.filePath);
        if (up.changed) {
          modifiedFiles.add(p.filePath);
          actions.push({ action: 'FIX-SCHEMA-UPGRADE', file: p.title, details: up.fixes });
        }
      }

      // 2. Fix unassigned designators (SCH-003) consistently in SCH + PCB
      const missingRefFindings = before.findings.filter((f) => f.ruleId === 'SCH-003' && f.autoFixable);
      if (missingRefFindings.length > 0) {
        const prefixCounters = new Map();
        const usedDes = new Set();
        for (const s of proj.schematics) {
          for (const c of s.components) {
            if (c.designator && !c.designator.includes('?')) {
              usedDes.add(c.designator);
              const m = c.designator.match(/^([A-Za-z]+)(\d+)$/);
              if (m) {
                prefixCounters.set(m[1], Math.max(prefixCounters.get(m[1]) || 0, Number(m[2])));
              }
            }
          }
        }
        const allocDes = (rawDes, name) => {
          const prefixMatch = String(rawDes || '').match(/^([A-Za-z]+)/);
          const inferredPrefix = prefixMatch?.[1]
            || (/CAP/i.test(name) ? 'C' : /IND/i.test(name) ? 'L' : /LED/i.test(name) ? 'LED' : /RES/i.test(name) ? 'R' : 'U');
          let num = (prefixCounters.get(inferredPrefix) || 0) + 1;
          while (usedDes.has(`${inferredPrefix}${num}`)) num += 1;
          prefixCounters.set(inferredPrefix, num);
          usedDes.add(`${inferredPrefix}${num}`);
          return `${inferredPrefix}${num}`;
        };

        for (const s of proj.schematics) {
          const { lines, mainDoc } = getMainDocAtomRecords(s.filePath);
          let ticket = mainDoc.maxTicket || 1;
          const appended = [];

          for (const comp of s.components) {
            if (comp.designator && !comp.designator.includes('?')) continue;
            const nextDes = allocDes(comp.designator, comp.name);
            for (const atom of mainDoc.atoms.values()) {
              if (atom.type === 'ATTR' && atom.data?.parentId === comp.id && atom.data?.key === 'Designator') {
                ticket += 1;
                appended.push(
                  formatRecord(
                    { type: 'ATTR', ticket, id: atom.id },
                    { ...atom.data, value: nextDes },
                  ),
                );
                actions.push({
                  action: 'FIX-REFDES-AUTO',
                  sheet: s.title,
                  componentId: comp.id,
                  from: comp.designator || '(empty)',
                  to: nextDes,
                });
              }
            }
            // Also fix matching unannotated PCB component at matching name/empty/question designator
            for (const pcb of proj.pcbs) {
              const { lines: pcbLines, mainDoc: pcbDoc } = getMainDocAtomRecords(pcb.filePath);
              let pcbTicket = pcbDoc.maxTicket || 1;
              const pcbAppended = [];
              for (const pComp of pcb.components) {
                if (pComp.designator && !pComp.designator.includes('?')) continue;
                if (pComp.name === comp.name || pComp.designator === comp.designator) {
                  for (const atom of pcbDoc.atoms.values()) {
                    if (atom.type === 'ATTR' && atom.data?.parentId === pComp.id && atom.data?.key === 'Designator') {
                      pcbTicket += 1;
                      pcbAppended.push(
                        formatRecord(
                          { type: 'ATTR', ticket: pcbTicket, id: atom.id },
                          { ...atom.data, value: nextDes },
                        ),
                      );
                      break;
                    }
                  }
                  break;
                }
              }
              if (pcbAppended.length > 0) {
                writeRawLines(pcb.filePath, [...pcbLines, ...pcbAppended]);
                modifiedFiles.add(pcb.filePath);
              }
            }
          }

          if (appended.length > 0) {
            writeRawLines(s.filePath, [...lines, ...appended]);
            modifiedFiles.add(s.filePath);
          }
        }
      }

      // 3. Fix single-pin net typos (SCH-002)
      const typoFindings = fixNetTypos
        ? before.findings.filter((f) => f.ruleId === 'SCH-002' && f.autoFixable && f.suggestedNet)
        : [];
      if (typoFindings.length > 0) {
        const renameMap = new Map(typoFindings.map((f) => [f.netName, f.suggestedNet]));
        for (const s of proj.schematics) {
          const { lines, mainDoc } = getMainDocAtomRecords(s.filePath);
          let ticket = mainDoc.maxTicket || 1;
          const appended = [];
          for (const atom of mainDoc.atoms.values()) {
            if (atom.type !== 'ATTR') continue;
            const k = atom.data?.key;
            const v = atom.data?.value;
            if ((k === 'NET' || k === 'Name' || k === 'Global Net Name') && renameMap.has(v)) {
              const targetNet = renameMap.get(v);
              ticket += 1;
              appended.push(
                formatRecord(
                  { type: 'ATTR', ticket, id: atom.id },
                  { ...atom.data, value: targetNet },
                ),
              );
              actions.push({ action: 'FIX-NET-TYPO', scope: s.title, from: v, to: targetNet });
            }
          }
          if (appended.length > 0) {
            writeRawLines(s.filePath, [...lines, ...appended]);
            modifiedFiles.add(s.filePath);
          }
        }

        for (const pcb of proj.pcbs) {
          const { lines, mainDoc } = getMainDocAtomRecords(pcb.filePath);
          let ticket = mainDoc.maxTicket || 1;
          const appended = [];
          for (const atom of mainDoc.atoms.values()) {
            if (atom.type === 'PAD_NET' && renameMap.has(atom.data?.padNet)) {
              ticket += 1;
              appended.push(
                formatRecord(
                  { type: 'PAD_NET', ticket, id: atom.id },
                  { ...atom.data, padNet: renameMap.get(atom.data.padNet) },
                ),
              );
            } else if (atom.type === 'LINE' && renameMap.has(atom.data?.netName)) {
              ticket += 1;
              appended.push(
                formatRecord(
                  { type: 'LINE', ticket, id: atom.id },
                  { ...atom.data, netName: renameMap.get(atom.data.netName) },
                ),
              );
            }
          }
          if (appended.length > 0) {
            writeRawLines(pcb.filePath, [...lines, ...appended]);
            modifiedFiles.add(pcb.filePath);
          }
        }
      }

      // 4. Repair PCB defects (PCB-001 micro-seg, PCB-002 90-deg chamfer, PCB-003/PWR-001 width, XTAL-001 NO_POURS)
      for (const pcb of proj.pcbs) {
        const { lines, mainDoc } = getMainDocAtomRecords(pcb.filePath);
        let ticket = mainDoc.maxTicket || 1;
        const appended = [];

        const lineRecords = new Map();
        for (const atom of mainDoc.atoms.values()) {
          if (atom.type === 'LINE' && [1, 2, 15, 16, 17, 18].includes(atom.data?.layerId)) {
            lineRecords.set(atom.id, { ...atom.data });
          }
        }

        // 4a. Micro-segments (< minSegmentMil)
        const microIds = new Set(
          before.findings
            .filter((f) => f.ruleId === 'PCB-001' && f.pcbTitle === pcb.title)
            .map((f) => f.trackId),
        );
        for (const tid of microIds) {
          const rec = lineRecords.get(tid);
          if (!rec) continue;
          const mx = round2((rec.startX + rec.endX) / 2);
          const my = round2((rec.startY + rec.endY) / 2);
          // Snap any adjacent line endpoint that touched start/end onto midpoint before tombstoning micro-seg
          for (const [otherId, oRec] of lineRecords.entries()) {
            if (otherId === tid || microIds.has(otherId)) continue;
            if (oRec.layerId !== rec.layerId || oRec.netName !== rec.netName) continue;
            let snapped = false;
            if (samePoint(oRec.startX, oRec.startY, rec.startX, rec.startY, 2) || samePoint(oRec.startX, oRec.startY, rec.endX, rec.endY, 2)) {
              oRec.startX = mx;
              oRec.startY = my;
              snapped = true;
            }
            if (samePoint(oRec.endX, oRec.endY, rec.startX, rec.startY, 2) || samePoint(oRec.endX, oRec.endY, rec.endX, rec.endY, 2)) {
              oRec.endX = mx;
              oRec.endY = my;
              snapped = true;
            }
            if (snapped) {
              ticket += 1;
              appended.push(formatRecord({ type: 'LINE', ticket, id: otherId }, oRec));
            }
          }
          ticket += 1;
          appended.push(tombstoneRecord('LINE', tid, ticket));
          lineRecords.delete(tid);
          actions.push({ action: 'FIX-MICRO-SEG', pcb: pcb.title, trackId: tid, net: rec.netName });
        }

        // 4b. Chamfer 90° corners (PCB-002)
        const rightAngleFindings = before.findings.filter(
          (f) => f.ruleId === 'PCB-002' && f.autoFixable && f.pcbTitle === pcb.title,
        );
        const retiredIds = new Set();
        for (const f of rightAngleFindings) {
          const [id1, id2] = f.trackIds;
          if (retiredIds.has(id1) || retiredIds.has(id2)) continue;
          const r1 = lineRecords.get(id1);
          const r2 = lineRecords.get(id2);
          if (!r1 || !r2) continue;

          const vx = f.x;
          const vy = f.y;
          const r1StartAtV = samePoint(r1.startX, r1.startY, vx, vy, 1.5);
          const r2StartAtV = samePoint(r2.startX, r2.startY, vx, vy, 1.5);
          const o1x = r1StartAtV ? r1.endX : r1.startX;
          const o1y = r1StartAtV ? r1.endY : r1.startY;
          const o2x = r2StartAtV ? r2.endX : r2.startX;
          const o2y = r2StartAtV ? r2.endY : r2.startY;

          const l1 = Math.hypot(o1x - vx, o1y - vy);
          const l2 = Math.hypot(o2x - vx, o2y - vy);
          const d = round2(Math.min(before.rules.chamferMil, l1 * 0.4, l2 * 0.4));
          if (d * Math.SQRT2 < 5) continue;

          const c1x = round2(vx + ((o1x - vx) / l1) * d);
          const c1y = round2(vy + ((o1y - vy) / l1) * d);
          const c2x = round2(vx + ((o2x - vx) / l2) * d);
          const c2y = round2(vy + ((o2y - vy) / l2) * d);

          if (r1StartAtV) {
            r1.startX = c1x;
            r1.startY = c1y;
          } else {
            r1.endX = c1x;
            r1.endY = c1y;
          }
          if (r2StartAtV) {
            r2.startX = c2x;
            r2.startY = c2y;
          } else {
            r2.endX = c2x;
            r2.endY = c2y;
          }

          const unifiedWidth = Math.max(r1.width || 10, r2.width || 10);
          r1.width = unifiedWidth;
          r2.width = unifiedWidth;

          ticket += 1;
          appended.push(formatRecord({ type: 'LINE', ticket, id: id1 }, r1));
          ticket += 1;
          appended.push(formatRecord({ type: 'LINE', ticket, id: id2 }, r2));

          const diagId = hex16();
          const diagRec = {
            partitionId: r1.partitionId ?? '',
            groupId: 0,
            netName: r1.netName || '',
            layerId: r1.layerId,
            startX: c1x,
            startY: c1y,
            endX: c2x,
            endY: c2y,
            width: unifiedWidth,
            locked: false,
            zIndex: r1.zIndex ?? -1,
          };
          ticket += 1;
          appended.push(formatRecord({ type: 'LINE', ticket, id: diagId }, diagRec));
          lineRecords.set(diagId, diagRec);
          retiredIds.add(id1);
          retiredIds.add(id2);

          actions.push({
            action: 'FIX-CORNER-45',
            pcb: pcb.title,
            net: r1.netName,
            corner: { x: vx, y: vy },
            chamferMil: d,
            newTrackId: diagId,
          });
        }

        // 4c. Mid-branch width jumps (PCB-003)
        for (const f of before.findings.filter((x) => x.ruleId === 'PCB-003' && x.pcbTitle === pcb.title)) {
          const [id1, id2] = f.trackIds;
          const r1 = lineRecords.get(id1);
          const r2 = lineRecords.get(id2);
          if (!r1 || !r2) continue;
          const targetW = Math.max(r1.width || 0, r2.width || 0);
          if (r1.width !== targetW) {
            r1.width = targetW;
            ticket += 1;
            appended.push(formatRecord({ type: 'LINE', ticket, id: id1 }, r1));
          }
          if (r2.width !== targetW) {
            r2.width = targetW;
            ticket += 1;
            appended.push(formatRecord({ type: 'LINE', ticket, id: id2 }, r2));
          }
          actions.push({ action: 'FIX-WIDTH-UNIFY', pcb: pcb.title, net: f.net, widthMil: targetW });
        }

        // 4d. Widen undersized power tracks (PWR-001)
        const targetPowerW = before.rules.minPowerWidthMil || DEFAULT_RULES.minPowerWidthMil;
        for (const [tid, rec] of lineRecords.entries()) {
          if (isPowerNet(rec.netName, before.rules) && (rec.width || 0) < targetPowerW) {
            const oldW = rec.width;
            rec.width = targetPowerW;
            ticket += 1;
            appended.push(formatRecord({ type: 'LINE', ticket, id: tid }, rec));
            actions.push({
              action: 'FIX-POWER-WIDEN',
              pcb: pcb.title,
              net: rec.netName,
              trackId: tid,
              fromMil: oldW,
              toMil: targetPowerW,
            });
          }
        }

        // 4e. Add missing crystal NO_POURS copper keepout REGION (XTAL-001)
        for (const f of before.findings.filter((x) => x.ruleId === 'XTAL-001' && x.pcbTitle === pcb.title)) {
          const b = f.bodyBounds;
          const cx = (b.minX + b.maxX) / 2;
          const cy = (b.minY + b.maxY) / 2;
          // Expand keepout to cover adjacent load capacitors within 260 mil of crystal center
          let minX = b.minX;
          let minY = b.minY;
          let maxX = b.maxX;
          let maxY = b.maxY;
          for (const comp of pcb.components) {
            if (!/^C\d+/i.test(comp.designator || '')) continue;
            if (Math.hypot(comp.x - cx, comp.y - cy) <= 260 && comp.bodyBounds) {
              minX = Math.min(minX, comp.bodyBounds.minX);
              minY = Math.min(minY, comp.bodyBounds.minY);
              maxX = Math.max(maxX, comp.bodyBounds.maxX);
              maxY = Math.max(maxY, comp.bodyBounds.maxY);
            }
          }
          const pad = 25;
          const rx = round2(minX - pad);
          const ryTop = round2(maxY + pad);
          const rw = round2(maxX - minX + pad * 2);
          const rh = round2(maxY - minY + pad * 2);

          for (const layerId of [1, 2]) {
            const regionId = hex16();
            ticket += 1;
            appended.push(
              formatRecord(
                { type: 'REGION', ticket, id: regionId },
                {
                  partitionId: '',
                  groupId: 0,
                  layerId,
                  locked: false,
                  zIndex: -1,
                  width: 2,
                  prohibitType: ['COPPER', 'FILL'],
                  path: [['R', rx, ryTop, rw, rh, 0, 0]],
                  name: 'PROHIBIT',
                  regionType: 'PROHIBIT',
                },
              ),
            );
          }
          actions.push({
            action: 'FIX-XTAL-NOPOUR',
            pcb: pcb.title,
            designator: f.designator,
            bounds: { minX: rx, maxX: rx + rw, minY: ryTop - rh, maxY: ryTop },
            layers: [1, 2],
          });
        }

        if (appended.length > 0) {
          writeRawLines(pcb.filePath, [...lines, ...appended]);
          modifiedFiles.add(pcb.filePath);
        }
      }

      return { modifiedFiles: Array.from(modifiedFiles), actions };
    },
    { validate: true, lenient: !strictFormat },
  );

  const after = await reviewProject(targetPath, {
    onlineBom,
    nativeDrc,
    lenientFormat: !strictFormat,
    rulesPath,
  });

  return {
    projectName: after.projectName,
    projectPath: after.projectPath,
    actionsApplied: actions.length,
    actions,
    blockedForManualReview,
    before: {
      counts: before.counts,
      pcbMetrics: before.pcbMetrics,
      findings: before.findings,
    },
    after: {
      counts: after.counts,
      pcbMetrics: after.pcbMetrics,
      drcReport: after.drcReport,
      formatReport: after.formatReport,
      findings: after.findings,
    },
  };
}

/**
 * Render a before/after repair report in clean Chinese Markdown.
 * @param {Awaited<ReturnType<typeof repairProject>>} res
 * @returns {string}
 */
export function formatRepairMarkdown(res) {
  const lines = [
    `# JLC-Forge 自动修复与复验对照报告 — ${res.projectName}`,
    '',
    `- **工程路径**: \`${res.projectPath}\``,
    `- **已执行安全修复动作数**: **${res.actionsApplied}**`,
    `- **人工复核拦截项数**: **${res.blockedForManualReview.length}**`,
    '',
    '## 修复前后量化对比（Before vs After）',
    '',
    '| 指标 | 修复前 (Before) | 修复后 (After) |',
    '| :--- | :---: | :---: |',
    `| 总缺陷数 | ${res.before.counts.total} | ${res.after.counts.total} |`,
    `| Error 严重缺陷 | ${res.before.counts.error} | ${res.after.counts.error} |`,
    `| Warning 警告 | ${res.before.counts.warning} | ${res.after.counts.warning} |`,
    `| 退化微段 (<4 mil) | ${res.before.pcbMetrics.microSegmentCount} | ${res.after.pcbMetrics.microSegmentCount} |`,
    `| 90° 直角走线 | ${res.before.pcbMetrics.rightAngleCount} | ${res.after.pcbMetrics.rightAngleCount} |`,
    `| 中途线宽突变 | ${res.before.pcbMetrics.widthJumpCount} | ${res.after.pcbMetrics.widthJumpCount} |`,
    `| 电源瓶颈 (<20 mil) | ${res.before.pcbMetrics.powerBottleneckCount} | ${res.after.pcbMetrics.powerBottleneckCount} |`,
    `| 晶振缺禁铺铜区 | ${res.before.pcbMetrics.missingXtalKeepoutCount} | ${res.after.pcbMetrics.missingXtalKeepoutCount} |`,
    '',
  ];

  if (res.actions.length > 0) {
    lines.push('## 已执行自动修复清单', '');
    for (const a of res.actions) {
      lines.push(`- \`${a.action}\`: ${JSON.stringify(a)}`);
    }
    lines.push('');
  }

  if (res.blockedForManualReview.length > 0) {
    lines.push('## ⛔ 拒绝盲修并拦截人工处理的高风险项', '');
    for (const b of res.blockedForManualReview) {
      lines.push(`- **\`${b.ruleId}\`** (${b.severity}): ${b.message}`);
    }
    lines.push('');
  }

  if (res.after.drcReport?.executed) {
    lines.push(`## 原生 DRC 复验: \`state=${res.after.drcReport.state}\`, violations=\`${res.after.drcReport.totalCount}\``, '');
  }

  return lines.join('\n');
}
