import fs from 'node:fs';

export const DEFAULT_RULES = {
  minSegmentMil: 4,
  minCornerAngleDeg: 125,
  rightAngleMinDeg: 85,
  rightAngleMaxDeg: 95,
  chamferMil: 16,
  minSignalWidthMil: 6,
  minPowerWidthMil: 20,
  minClearanceMil: 6,
  minEdgeClearanceMil: 15,
  minComponentGapMil: 4,
  handSolderRecommendedGapMil: 39.37, // ~1 mm
  copperThicknessOz: 1,
  tempRiseC: 10,
  powerNetPatterns: [
    '^(VCC|VDD|VBUS|VIN|VOUT|VBAT|VSYS|AVCC|DVDD|PVDD)$',
    '^\\+?(\\d+V\\d*|\\d+\\.\\d+V)$',
    '^(V_?IN|V_?OUT|V_?BUS|3V3|5V0?|12V|24V)$',
  ],
  groundNetPatterns: ['^(GND|AGND|PGND|DGND|VSS|GND_.*)$'],
};

/**
 * Load default rules merged with optional user JSON overrides.
 * @param {string} [customRulesPath]
 */
export function loadRulesConfig(customRulesPath) {
  if (!customRulesPath) return { ...DEFAULT_RULES };
  const raw = JSON.parse(fs.readFileSync(customRulesPath, 'utf8'));
  return { ...DEFAULT_RULES, ...raw };
}

export function isPowerNet(netName, rules = DEFAULT_RULES) {
  const s = String(netName || '').trim();
  if (!s) return false;
  return (rules.powerNetPatterns || DEFAULT_RULES.powerNetPatterns).some((pat) => new RegExp(pat, 'i').test(s));
}

export function isGroundNet(netName, rules = DEFAULT_RULES) {
  const s = String(netName || '').trim();
  if (!s) return false;
  return (rules.groundNetPatterns || DEFAULT_RULES.groundNetPatterns).some((pat) => new RegExp(pat, 'i').test(s));
}

/**
 * Estimate IPC-2221 outer layer trace current capacity (Amps).
 * @param {number} widthMil
 * @param {number} [copperOz=1]
 * @param {number} [tempRiseC=10]
 * @returns {number}
 */
export function estimateIpc2221Ampacity(widthMil, copperOz = 1, tempRiseC = 10) {
  if (!Number.isFinite(widthMil) || widthMil <= 0) return 0;
  const thicknessMil = copperOz * 1.378;
  const areaMil2 = widthMil * thicknessMil;
  const amps = 0.048 * Math.pow(tempRiseC, 0.44) * Math.pow(areaMil2, 0.725);
  return Math.round(amps * 100) / 100;
}
