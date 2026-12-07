import fs from 'node:fs';
import path from 'node:path';
import {
  appendRecordsToMainDoc,
  formatRecord,
  hex16,
  transactionalModifyProject,
} from '../eprj3/writer.mjs';
import { parseEprj3Project, parseLogText, resolveEprj3Paths } from '../eprj3/parser.mjs';
import { findBaseReplacementInCatalog } from '../library/catalog.mjs';
import { reviewProject } from '../review/engine.mjs';

const MM_TO_MIL = 39.37007874;

function round2(n) {
  return Math.round(n * 100) / 100;
}

function pointToSegmentDist(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function segmentToBoxDist(x1, y1, x2, y2, box) {
  if (x1 >= box.minX && x1 <= box.maxX && y1 >= box.minY && y1 <= box.maxY) return 0;
  if (x2 >= box.minX && x2 <= box.maxX && y2 >= box.minY && y2 <= box.maxY) return 0;
  const ccw = (p1x, p1y, p2x, p2y, p3x, p3y) => (p3y - p1y) * (p2x - p1x) > (p2y - p1y) * (p3x - p1x);
  const segsHit = (ax, ay, bx, by, cx, cy, dx, dy) =>
    ccw(ax, ay, cx, cy, dx, dy) !== ccw(bx, by, cx, cy, dx, dy)
    && ccw(ax, ay, bx, by, cx, cy) !== ccw(ax, ay, bx, by, dx, dy);
  const corners = [
    [box.minX, box.minY, box.maxX, box.minY],
    [box.maxX, box.minY, box.maxX, box.maxY],
    [box.maxX, box.maxY, box.minX, box.maxY],
    [box.minX, box.maxY, box.minX, box.minY],
  ];
  let best = Infinity;
  for (const [cx, cy, dx, dy] of corners) {
    if (segsHit(x1, y1, x2, y2, cx, cy, dx, dy)) return 0;
    best = Math.min(
      best,
      pointToSegmentDist(x1, y1, cx, cy, dx, dy),
      pointToSegmentDist(x2, y2, cx, cy, dx, dy),
      pointToSegmentDist(cx, cy, x1, y1, x2, y2),
      pointToSegmentDist(dx, dy, x1, y1, x2, y2),
    );
  }
  return best;
}

/**
 * Parse natural-language ECO instructions into a structured ecoSpec.
 * @param {string} prompt
 */
export function parseRevisePrompt(prompt) {
  const text = String(prompt || '').trim();
  const eco = {};

  const sizeMatch = text.match(/(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)\s*mm/i);
  if (sizeMatch) {
    eco.resizeBoard = {
      widthMm: Number(sizeMatch[1]),
      heightMm: Number(sizeMatch[2]),
    };
  }

  const netMatch = text.match(/\b(5V|3V3|VCC|VDD|VBUS|VIN|VOUT)\b[^0-9]{0,24}?(\d+(?:\.\d+)?)\s*mil/i);
  if (netMatch) {
    eco.widenNet = {
      net: netMatch[1].toUpperCase(),
      widthMil: Number(netMatch[2]),
    };
  }

  if (/基础库|base\s*part|替换.*被动|upgrade.*passive/i.test(text)) {
    eco.upgradeBasePassives = true;
  }

  const verMatch = text.match(/(?:REV(?:ISION)?\s*[-_ ]?[0-9]+(?:\.[0-9]+)*|v[0-9]+(?:\.[0-9]+)+)/i);
  if (verMatch) {
    eco.versionLabel = verMatch[0].toUpperCase().replace(/\s+/g, ' ');
  }

  return eco;
}

/**
 * Execute constraint-preserving incremental ECO revisions in-place on an existing `.eprj3` project.
 * @param {string} targetPath
 * @param {{ prompt?: string, ecoSpec?: any, onlineBom?: boolean, strictFormat?: boolean }} [options]
 */
export async function reviseProject(targetPath, options = {}) {
  const { projectDir } = resolveEprj3Paths(targetPath);
  const parsedEco = options.prompt ? parseRevisePrompt(options.prompt) : {};
  const ecoSpec = { ...parsedEco, ...(options.ecoSpec || {}) };

  const before = parseEprj3Project(projectDir);
  const beforeReview = await reviewProject(projectDir, {
    onlineBom: Boolean(options.onlineBom),
    lenientFormat: options.strictFormat === false,
  });

  const pcb = before.pcbs[0];
  if (!pcb) {
    return { ok: false, refused: true, code: 'NO_PCB', reason: '工程不含 PCB 文档，无法执行 PCB 增量改版。' };
  }

  // 1. Validate resizeBoard safety BEFORE mutating anything
  if (ecoSpec.resizeBoard) {
    const newW = round2(Number(ecoSpec.resizeBoard.widthMm) * MM_TO_MIL);
    const newH = round2(Number(ecoSpec.resizeBoard.heightMm) * MM_TO_MIL);
    if (!Number.isFinite(newW) || !Number.isFinite(newH) || newW < 200 || newH < 200) {
      return {
        ok: false,
        refused: true,
        code: 'INVALID_BOARD_SIZE',
        reason: `目标板框尺寸非法: ${ecoSpec.resizeBoard.widthMm}x${ecoSpec.resizeBoard.heightMm} mm`,
      };
    }
    const clipped = [];
    for (const c of pcb.components) {
      if (!c.bodyBounds) continue;
      if (
        c.bodyBounds.minX < -5
        || c.bodyBounds.minY < -5
        || c.bodyBounds.maxX > newW + 5
        || c.bodyBounds.maxY > newH + 5
      ) {
        clipped.push({
          designator: c.designator,
          bounds: c.bodyBounds,
          newBoardMil: { widthMil: newW, heightMil: newH },
        });
      }
    }
    if (clipped.length > 0) {
      return {
        ok: false,
        refused: true,
        code: 'UNSAFE_RESIZE',
        reason: `拒绝执行缩板：目标板框 (${ecoSpec.resizeBoard.widthMm}x${ecoSpec.resizeBoard.heightMm}mm = ${newW}x${newH}mil) 会裁切现有器件 ${clipped.map((c) => c.designator).join(', ')}。`,
        clippedComponents: clipped,
        preservedUuids: true,
      };
    }
  }

  // 2. Validate widenNet clearance safety BEFORE mutating
  if (ecoSpec.widenNet) {
    const { net, widthMil } = ecoSpec.widenNet;
    const targetTracks = pcb.tracks.filter((t) => t.net === net);
    if (targetTracks.length === 0) {
      return {
        ok: false,
        refused: true,
        code: 'NET_NOT_FOUND',
        reason: `PCB 中未找到网络 ${net} 的走线，无法加宽。`,
      };
    }
    const clearanceViolations = [];
    for (const tr of targetTracks) {
      for (const comp of pcb.components) {
        for (const pad of comp.pads || []) {
          if (pad.layerId !== 12 && pad.layerId !== tr.layerId) continue;
          if ((pad.net || '') === net) continue;
          const padBox = {
            minX: pad.x - (pad.width || 20) / 2,
            maxX: pad.x + (pad.width || 20) / 2,
            minY: pad.y - (pad.height || 20) / 2,
            maxY: pad.y + (pad.height || 20) / 2,
          };
          const d = segmentToBoxDist(tr.startX, tr.startY, tr.endX, tr.endY, padBox) - widthMil / 2;
          if (d < 6) {
            clearanceViolations.push({
              component: comp.designator,
              pad: pad.num,
              otherNet: pad.net || '(空)',
              clearanceMil: round2(d),
            });
          }
        }
      }
    }
    if (clearanceViolations.length > 0) {
      return {
        ok: false,
        refused: true,
        code: 'UNSAFE_WIDEN_NET',
        reason: `拒绝盲目将 ${net} 加宽至 ${widthMil} mil：将导致与相邻焊盘间距低于 6 mil (${clearanceViolations.slice(0, 3).map((v) => `${v.component}.${v.pad}:${v.clearanceMil}mil`).join(', ')})。`,
        clearanceViolations,
        preservedUuids: true,
      };
    }
  }

  const actions = [];
  const skipped = [];

  // Execute transactional mutation
  const tx = await transactionalModifyProject(
    projectDir,
    async () => {
      const modifiedFiles = [];

      // Mutate PCB
      const pcbLinesNeeded = [];
      let pcbEdited = false;

      if (ecoSpec.resizeBoard) {
        const newW = round2(ecoSpec.resizeBoard.widthMm * MM_TO_MIL);
        const newH = round2(ecoSpec.resizeBoard.heightMm * MM_TO_MIL);
        const oldOutline = pcb.boardOutline;
        const outlineId = oldOutline?.id || oldOutline?.shapes?.[0]?.id;
        if (oldOutline && outlineId) {
          pcbLinesNeeded.push({
            build: (mainDoc, next) => {
              const atom = mainDoc.atoms.get(`POLY\u0000${outlineId}`);
              if (!atom) return [];
              pcbEdited = true;
              const out = [
                formatRecord(
                  { type: 'POLY', ticket: next(), id: outlineId },
                  { ...atom.data, path: ['R', 0, newH, newW, newH, 0, 0] },
                ),
              ];
              for (const pour of pcb.pours) {
                const pAtom = mainDoc.atoms.get(`POUR\u0000${pour.id}`);
                if (pAtom) {
                  out.push(
                    formatRecord(
                      { type: 'POUR', ticket: next(), id: pour.id },
                      { ...pAtom.data, path: [['R', 20, round2(newH - 20), round2(newW - 40), round2(newH - 40), 0, 0]] },
                    ),
                  );
                }
              }
              return out;
            },
          });
          actions.push({
            type: 'resizeBoard',
            before: {
              widthMil: oldOutline.width,
              heightMil: oldOutline.height,
              widthMm: round2(oldOutline.width / MM_TO_MIL),
              heightMm: round2(oldOutline.height / MM_TO_MIL),
            },
            after: {
              widthMil: newW,
              heightMil: newH,
              widthMm: ecoSpec.resizeBoard.widthMm,
              heightMm: ecoSpec.resizeBoard.heightMm,
            },
          });
        }
      }

      if (ecoSpec.widenNet) {
        const { net, widthMil } = ecoSpec.widenNet;
        const targetTracks = pcb.tracks.filter((t) => t.net === net);
        const oldWidths = [...new Set(targetTracks.map((t) => t.width))];
        pcbLinesNeeded.push({
          build: (mainDoc, next) => {
            const out = [];
            for (const tr of targetTracks) {
              const atom = mainDoc.atoms.get(`LINE\u0000${tr.id}`);
              if (!atom) continue;
              pcbEdited = true;
              out.push(
                formatRecord(
                  { type: 'LINE', ticket: next(), id: tr.id },
                  { ...atom.data, width: widthMil },
                ),
              );
            }
            return out;
          },
        });
        actions.push({
          type: 'widenNet',
          net,
          trackCount: targetTracks.length,
          beforeWidthsMil: oldWidths,
          afterWidthMil: widthMil,
        });
      }

      if (ecoSpec.versionLabel) {
        const newH = ecoSpec.resizeBoard
          ? round2(ecoSpec.resizeBoard.heightMm * MM_TO_MIL)
          : (pcb.boardOutline?.height || 1000);
        const newW = ecoSpec.resizeBoard
          ? round2(ecoSpec.resizeBoard.widthMm * MM_TO_MIL)
          : (pcb.boardOutline?.width || 1500);
        pcbLinesNeeded.push({
          build: (mainDoc, next) => {
            pcbEdited = true;
            const titleStr = pcb.strings.find((s) => s.layerId === 3);
            if (titleStr) {
              const atom = mainDoc.atoms.get(`STRING\u0000${titleStr.id}`);
              if (atom) {
                const baseText = String(atom.data.text || before.name.toUpperCase()).replace(/\s+(?:V|REV)[0-9. ]*$/i, '');
                return [
                  formatRecord(
                    { type: 'STRING', ticket: next(), id: titleStr.id },
                    {
                      ...atom.data,
                      x: round2(newW / 2),
                      y: round2(newH - 55),
                      text: `${baseText} ${ecoSpec.versionLabel}`,
                    },
                  ),
                ];
              }
            }
            return [
              formatRecord(
                { type: 'STRING', ticket: next(), id: hex16() },
                {
                  partitionId: '',
                  groupId: 0,
                  layerId: 3,
                  x: round2(newW / 2),
                  y: round2(newH - 55),
                  text: `${before.name.toUpperCase()} ${ecoSpec.versionLabel}`,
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
                },
              ),
            ];
          },
        });
        actions.push({ type: 'versionLabel', label: ecoSpec.versionLabel });
      }

      if (pcbLinesNeeded.length > 0) {
        appendRecordsToMainDoc(pcb.filePath, ({ doc, nextTicket }) => {
          const all = [];
          for (const item of pcbLinesNeeded) {
            all.push(...(item.build(doc, nextTicket) || []));
          }
          return all;
        });
        if (pcbEdited) modifiedFiles.push(pcb.filePath);
      }

      // Upgrade non-base passives in schematic if exact-footprint replacement exists
      if (ecoSpec.upgradeBasePassives) {
        const bomMap = new Map((beforeReview.bomReport?.items || []).map((b) => [b.designator, b]));
        for (const sch of before.schematics) {
          const schEdits = [];
          for (const sc of sch.components) {
            const bomItem = bomMap.get(sc.designator);
            if (!bomItem || bomItem.libraryType === 'base') continue;
            const pcbComp = pcb.components.find((pc) => pc.designator === sc.designator);
            const fpName = pcbComp?.footprint || '';
            const rep = findBaseReplacementInCatalog({
              designator: sc.designator,
              footprint: fpName,
              name: sc.name,
            });
            if (!rep || String(rep.footprint || '').toUpperCase() !== fpName.toUpperCase()) {
              skipped.push({
                designator: sc.designator,
                reason: `无同封装 (${fpName || '未知'}) 立创基础库替代件，已安全保留原器件`,
              });
              continue;
            }
            schEdits.push({ sc, rep });
          }

          if (schEdits.length > 0) {
            appendRecordsToMainDoc(sch.filePath, ({ doc, nextTicket }) => {
              const out = [];
              for (const { sc, rep } of schEdits) {
                for (const atom of doc.atoms.values()) {
                  if (atom.type === 'ATTR' && atom.data?.parentId === sc.id && (atom.data.key === 'Supplier Part' || atom.data.key === 'LCSC Part')) {
                    out.push(formatRecord({ type: 'ATTR', ticket: nextTicket(), id: atom.id }, { ...atom.data, value: rep.lcscPart }));
                  }
                }
                actions.push({
                  type: 'upgradeBasePassive',
                  designator: sc.designator,
                  from: sc.lcscPart,
                  to: rep.lcscPart,
                  footprint: rep.footprint,
                });
              }
              return out;
            });
            modifiedFiles.push(sch.filePath);
          }
        }
      }

      // Check existing schematic & PCB lines integrity via parser check
      parseLogText(fs.readFileSync(pcb.filePath, 'utf8'));

      return { modifiedFiles };
    },
    { validate: true, lenient: options.strictFormat === false },
  );

  const after = parseEprj3Project(projectDir);
  const afterReview = await reviewProject(projectDir, {
    onlineBom: Boolean(options.onlineBom),
    lenientFormat: options.strictFormat === false,
  });

  // Verify UUID preservation and untouched component position preservation
  const beforePcb = before.pcbs[0];
  const afterPcb = after.pcbs[0];
  let untouchedCount = 0;
  for (const bc of beforePcb.components) {
    const ac = afterPcb.components.find((c) => c.designator === bc.designator);
    if (ac && ac.x === bc.x && ac.y === bc.y && ac.angle === bc.angle) {
      untouchedCount += 1;
    }
  }

  const report = {
    ok: afterReview.productionGatePassed && tx.ok,
    refused: false,
    projectName: after.name,
    projectDir,
    prompt: options.prompt || null,
    ecoSpec,
    actions,
    skipped,
    preservedIdentity: {
      projectNameMatch: before.name === after.name,
      schematicUuidPreserved: before.schematics[0]?.docUuid === after.schematics[0]?.docUuid,
      pcbUuidPreserved: beforePcb.docUuid === afterPcb.docUuid,
      untouchedComponentsPreserved: `${untouchedCount}/${beforePcb.components.length}`,
    },
    beforeReviewCounts: beforeReview.counts,
    afterReviewCounts: afterReview.counts,
    afterProductionGatePassed: afterReview.productionGatePassed,
    validations: tx.validations,
    remainingFindings: afterReview.findings.filter((f) => f.severity !== 'info'),
  };

  fs.writeFileSync(path.join(projectDir, 'eco-report.json'), JSON.stringify(report, null, 2), 'utf8');
  fs.writeFileSync(path.join(projectDir, 'eco-report.md'), formatReviseMarkdown(report), 'utf8');

  return report;
}

/**
 * Format an ECO revision report as Chinese Markdown.
 * @param {any} report
 */
export function formatReviseMarkdown(report) {
  if (report.refused) {
    return [
      `# JLC-Forge ECO 增量改版拦截报告 — ${report.code}`,
      '',
      `- **处理结果**: ⛔ 安全拦截，未对原工程做任何破坏性写入`,
      `- **拦截原因**: ${report.reason}`,
      '',
    ].join('\n');
  }

  const lines = [
    `# JLC-Forge ECO 增量改版报告 — ${report.projectName}`,
    '',
    `- **改版指令**: ${report.prompt || JSON.stringify(report.ecoSpec)}`,
    `- **工程身份保留**: 工程名=${report.preservedIdentity.projectNameMatch}, 原理图UUID=${report.preservedIdentity.schematicUuidPreserved}, PCB UUID=${report.preservedIdentity.pcbUuidPreserved}, 未受影响器件坐标保留=${report.preservedIdentity.untouchedComponentsPreserved}`,
    `- **改版前 DFM 统计**: Error=${report.beforeReviewCounts.error}, Warning=${report.beforeReviewCounts.warning}`,
    `- **改版后 DFM 统计**: Error=${report.afterReviewCounts.error}, Warning=${report.afterReviewCounts.warning}（Gate: ${report.afterProductionGatePassed ? '✅ PASS' : '❌ FAIL'}）`,
    '',
    '## 执行的 ECO 变更',
    '',
  ];

  for (const act of report.actions) {
    lines.push(`- \`${act.type}\`: ${JSON.stringify(act)}`);
  }
  if (report.skipped.length > 0) {
    lines.push('', '## 安全跳过项', '');
    for (const s of report.skipped) {
      lines.push(`- \`${s.designator}\`: ${s.reason}`);
    }
  }
  lines.push('');
  return lines.join('\n');
}
