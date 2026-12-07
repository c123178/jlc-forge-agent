import { getCatalogPart } from '../library/catalog.mjs';

export const SUPPORTED_DOMAINS = [
  'typec-ldo-power',
  'ne555-astable',
  'i2c-sensor-hub',
  'mcu-min-system',
];

const OUT_OF_SCOPE_PATTERNS = [
  { re: /DDR[345]|LPDDR/i, label: '高速 DDR 内存总线' },
  { re: /PCIe/i, label: 'PCIe 高速差分协议' },
  { re: /BGA\b/i, label: '高密度 BGA 扇出与盲埋孔' },
  { re: /(?:24|60|77)\s*GHz|毫米波|雷达|射频|RF\b|天线/i, label: '高频射频/毫米波微波链路' },
  { re: /SPICE|电磁仿真|热仿真|3D\s*光追/i, label: 'SPICE / 电磁热仿真 / 3D 光追渲染（官方 CLI 暂不开放）' },
  { re: /(?:6|8|10|12)\s*层|服务器主板|FPGA/i, label: '4 层以上高多层板或大型 FPGA 系统' },
];

export const DOMAIN_META = {
  'typec-ldo-power': {
    title: 'USB Type-C 5V 转 3.3V 稳压电源模块',
    defaultSize: { widthMm: 40, heightMm: 25 },
    keywords: /type-?c|usb-?c|ams1117|ldo|稳压|电源|5v.*3\.3v|3\.3v.*电源/i,
  },
  'ne555-astable': {
    title: 'NE555 多谐振荡脉冲呼吸/闪烁扩展板',
    defaultSize: { widthMm: 50, heightMm: 35 },
    keywords: /555|ne555|振荡|闪烁|脉冲|定时/i,
  },
  'i2c-sensor-hub': {
    title: 'I2C 传感器双接口供电与上拉扩展板',
    defaultSize: { widthMm: 50, heightMm: 35 },
    keywords: /i2c|sensor|传感器|温湿度|扩展板|上拉/i,
  },
  'mcu-min-system': {
    title: 'CH32V003 RISC-V MCU 最小系统板（含 12MHz 晶振与 SWIO）',
    defaultSize: { widthMm: 60, heightMm: 40 },
    keywords: /mcu|ch32|单片机|最小系统|stm32|晶振|swio|开发板/i,
  },
};

function sanitizeSlug(raw, fallback) {
  const cleaned = String(raw || '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
  return cleaned || fallback;
}

/**
 * Validate a CircuitSpec IR object before compiling to `.eprj3`.
 * @param {any} spec
 * @returns {{ ok: boolean, errors: string[], warnings: string[] }}
 */
export function validateCircuitSpec(spec) {
  const errors = [];
  const warnings = [];

  if (!spec || typeof spec !== 'object') {
    return { ok: false, errors: ['CircuitSpec 必须为非空对象'], warnings };
  }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,48}$/.test(String(spec.projectName || ''))) {
    errors.push(`projectName "${spec.projectName}" 必须为短纯英文/数字 slug（禁止空格或中文，符合嘉立创 CLI 规范）`);
  }
  if (!SUPPORTED_DOMAINS.includes(spec.domain)) {
    errors.push(`domain "${spec.domain}" 不在支持列表 (${SUPPORTED_DOMAINS.join(', ')})`);
  }
  const bw = Number(spec.board?.widthMm);
  const bh = Number(spec.board?.heightMm);
  if (!Number.isFinite(bw) || bw < 20 || bw > 200 || !Number.isFinite(bh) || bh < 20 || bh > 200) {
    errors.push(`board 尺寸 (${bw} x ${bh} mm) 超出合理范围 [20, 200] mm`);
  }
  if (spec.board?.layers !== 2) {
    errors.push(`仅支持 2 层板编译，收到 layers=${spec.board?.layers}`);
  }
  if (!Array.isArray(spec.components) || spec.components.length === 0) {
    errors.push('components 不能为空');
  }

  const seenDes = new Set();
  for (const c of spec.components || []) {
    if (!c.designator || seenDes.has(c.designator)) {
      errors.push(`器件位号重复或缺失: "${c.designator}"`);
    }
    seenDes.add(c.designator);

    const cat = getCatalogPart(c.lcscPart);
    if (!cat) {
      errors.push(`器件 ${c.designator} 使用的料号 ${c.lcscPart} 不在官方验证零件缓存库中（禁止臆造自定义封装/符号）`);
    } else {
      const validPinNums = new Set((cat.pins || []).map((p) => String(p.number)));
      for (const pinNum of Object.keys(c.pins || {})) {
        if (!validPinNums.has(String(pinNum))) {
          errors.push(`器件 ${c.designator} (${c.lcscPart}) 引脚编号 "${pinNum}" 在真实符号中不存在`);
        }
      }
    }

    if (!Number.isFinite(c.pcb?.xMil) || !Number.isFinite(c.pcb?.yMil)) {
      errors.push(`器件 ${c.designator} 缺少有效 PCB 坐标 (xMil, yMil)`);
    }
  }

  const powerW = Number(spec.constraints?.powerWidthMil || 22);
  const sigW = Number(spec.constraints?.signalWidthMil || 10);
  if (powerW < 20) warnings.push(`电源线宽 ${powerW} mil 低于 20 mil，将触发 PWR-001 警告`);
  if (sigW < 6) errors.push(`信号线宽 ${sigW} mil 低于最小工艺 6 mil`);

  return { ok: errors.length === 0, errors, warnings };
}

function parseBoardDimensions(prompt, defaultSize) {
  const m = String(prompt || '').match(/(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)\s*mm/i);
  if (!m) return { ...defaultSize };
  const w = Math.max(30, Math.min(180, Number(m[1])));
  const h = Math.max(22, Math.min(180, Number(m[2])));
  return { widthMm: w, heightMm: h };
}

function parsePowerWidth(prompt, fallback = 22) {
  const m = String(prompt || '').match(/(\d+(?:\.\d+)?)\s*mil/i);
  if (!m) return fallback;
  return Math.max(20, Math.min(40, Math.round(Number(m[1]))));
}

export function inferDomainFromPrompt(prompt, explicitDomain) {
  if (explicitDomain) {
    return SUPPORTED_DOMAINS.includes(explicitDomain) ? explicitDomain : null;
  }
  const text = String(prompt || '');
  // Match more specific domains before generic power keyword
  if (DOMAIN_META['mcu-min-system'].keywords.test(text)) return 'mcu-min-system';
  if (DOMAIN_META['ne555-astable'].keywords.test(text)) return 'ne555-astable';
  if (DOMAIN_META['i2c-sensor-hub'].keywords.test(text)) return 'i2c-sensor-hub';
  if (DOMAIN_META['typec-ldo-power'].keywords.test(text)) return 'typec-ldo-power';
  return 'typec-ldo-power';
}

function buildTypecLdoSpec({ projectName, widthMm, heightMm, powerWidthMil }) {
  return {
    projectName,
    title: 'USB Type-C 5V-to-3.3V LDO Power Board',
    domain: 'typec-ldo-power',
    board: { widthMm, heightMm, layers: 2 },
    modules: [
      { id: 'usb', title: '1. USB Type-C Input & CC Config', schBox: { x1: 60, y1: -80, x2: 460, y2: -460 } },
      { id: 'ldo', title: '2. 5V to 3.3V AMS1117 Regulation', schBox: { x1: 500, y1: -80, x2: 960, y2: -460 } },
      { id: 'io', title: '3. Power LED & 4P Output Header', schBox: { x1: 1000, y1: -80, x2: 1420, y2: -460 } },
    ],
    components: [
      {
        designator: 'J1',
        value: 'TYPE-C-16P',
        lcscPart: 'C2765186',
        module: 'usb',
        sch: { x: 220, y: -270, rotation: 0 },
        pcb: { xMil: 210, yMil: 492, angle: 270, layerId: 1 },
        pins: {
          A1B12: 'GND', B1A12: 'GND', 13: 'GND', 14: 'GND',
          A4B9: '5V', B4A9: '5V',
          A5: 'CC1', B5: 'CC2',
        },
      },
      {
        designator: 'R1',
        value: '5.1k',
        lcscPart: 'C23186',
        module: 'usb',
        sch: { x: 150, y: -410, rotation: 0 },
        pcb: { xMil: 450, yMil: 260, angle: 0, layerId: 1 },
        pins: { 1: 'CC1', 2: 'GND' },
      },
      {
        designator: 'R2',
        value: '5.1k',
        lcscPart: 'C23186',
        module: 'usb',
        sch: { x: 350, y: -410, rotation: 0 },
        pcb: { xMil: 450, yMil: 740, angle: 0, layerId: 1 },
        pins: { 1: 'CC2', 2: 'GND' },
      },
      {
        designator: 'C1',
        value: '10uF',
        lcscPart: 'C19702',
        module: 'ldo',
        sch: { x: 570, y: -220, rotation: 90 },
        pcb: { xMil: 640, yMil: 740, angle: 90, layerId: 1 },
        pins: { 1: '5V', 2: 'GND' },
      },
      {
        designator: 'U1',
        value: 'AMS1117-3.3',
        lcscPart: 'C6186',
        module: 'ldo',
        sch: { x: 730, y: -240, rotation: 0 },
        pcb: { xMil: 880, yMil: 492, angle: 0, layerId: 1 },
        pins: { 1: 'GND', 2: '3V3', 3: '5V', 4: '3V3' },
      },
      {
        designator: 'C2',
        value: '10uF',
        lcscPart: 'C19702',
        module: 'ldo',
        sch: { x: 880, y: -220, rotation: 90 },
        pcb: { xMil: 1140, yMil: 740, angle: 90, layerId: 1 },
        pins: { 1: '3V3', 2: 'GND' },
      },
      {
        designator: 'C3',
        value: '100nF',
        lcscPart: 'C14663',
        module: 'ldo',
        sch: { x: 880, y: -380, rotation: 90 },
        pcb: { xMil: 1140, yMil: 260, angle: 90, layerId: 1 },
        pins: { 1: '3V3', 2: 'GND' },
      },
      {
        designator: 'R3',
        value: '1k',
        lcscPart: 'C21190',
        module: 'io',
        sch: { x: 1100, y: -220, rotation: 0 },
        pcb: { xMil: 1140, yMil: 500, angle: 90, layerId: 1 },
        pins: { 1: '3V3', 2: 'LED_A' },
      },
      {
        designator: 'D1',
        value: 'RED_LED',
        lcscPart: 'C2286',
        module: 'io',
        sch: { x: 1100, y: -340, rotation: 0 },
        pcb: { xMil: 1140, yMil: 380, angle: 270, layerId: 1 },
        pins: { 1: 'LED_A', 2: 'GND' },
      },
      {
        designator: 'J2',
        value: 'HDR-4P-PWR',
        lcscPart: 'C124378',
        module: 'io',
        sch: { x: 1300, y: -260, rotation: 0 },
        pcb: { xMil: 1410, yMil: 492, angle: 90, layerId: 1 },
        pins: { 1: '5V', 2: '3V3', 3: 'GND', 4: 'GND' },
      },
    ],
    constraints: { powerWidthMil, signalWidthMil: 10, clearanceMil: 6 },
  };
}

function buildNe555Spec({ projectName, widthMm, heightMm, powerWidthMil }) {
  return {
    projectName,
    title: 'NE555 Astable Oscillator & LED Pulser',
    domain: 'ne555-astable',
    board: { widthMm, heightMm, layers: 2 },
    modules: [
      { id: 'usb', title: '1. USB Type-C 5V Power Input', schBox: { x1: 60, y1: -80, x2: 460, y2: -460 } },
      { id: 'timer', title: '2. NE555 Astable Core', schBox: { x1: 500, y1: -80, x2: 1040, y2: -500 } },
      { id: 'io', title: '3. Status LED & 4P Output', schBox: { x1: 1080, y1: -80, x2: 1480, y2: -460 } },
    ],
    components: [
      {
        designator: 'J1',
        value: 'TYPE-C-16P',
        lcscPart: 'C2765186',
        module: 'usb',
        sch: { x: 220, y: -270, rotation: 0 },
        pcb: { xMil: 220, yMil: 689, angle: 270, layerId: 1 },
        pins: {
          A1B12: 'GND', B1A12: 'GND', 13: 'GND', 14: 'GND',
          A4B9: '5V', B4A9: '5V',
          A5: 'CC1', B5: 'CC2',
        },
      },
      {
        designator: 'R1',
        value: '5.1k',
        lcscPart: 'C23186',
        module: 'usb',
        sch: { x: 150, y: -410, rotation: 0 },
        pcb: { xMil: 470, yMil: 400, angle: 0, layerId: 1 },
        pins: { 1: 'CC1', 2: 'GND' },
      },
      {
        designator: 'R2',
        value: '5.1k',
        lcscPart: 'C23186',
        module: 'usb',
        sch: { x: 350, y: -410, rotation: 0 },
        pcb: { xMil: 470, yMil: 980, angle: 0, layerId: 1 },
        pins: { 1: 'CC2', 2: 'GND' },
      },
      {
        designator: 'C1',
        value: '10uF',
        lcscPart: 'C19702',
        module: 'timer',
        sch: { x: 560, y: -180, rotation: 90 },
        pcb: { xMil: 700, yMil: 1120, angle: 0, layerId: 1 },
        pins: { 1: '5V', 2: 'GND' },
      },
      {
        designator: 'U1',
        value: 'NE555DR',
        lcscPart: 'C7593',
        module: 'timer',
        sch: { x: 770, y: -260, rotation: 0 },
        pcb: { xMil: 960, yMil: 689, angle: 0, layerId: 1 },
        pins: {
          1: 'GND',
          2: 'N_TRIG',
          3: 'OUT_555',
          4: '5V',
          5: 'N_CONT',
          6: 'N_TRIG',
          7: 'N_DISCH',
          8: '5V',
        },
      },
      {
        designator: 'R3',
        value: '10k',
        lcscPart: 'C25804',
        module: 'timer',
        sch: { x: 630, y: -330, rotation: 0 },
        pcb: { xMil: 760, yMil: 920, angle: 90, layerId: 1 },
        pins: { 1: '5V', 2: 'N_DISCH' },
      },
      {
        designator: 'R4',
        value: '10k',
        lcscPart: 'C25804',
        module: 'timer',
        sch: { x: 630, y: -420, rotation: 0 },
        pcb: { xMil: 760, yMil: 690, angle: 90, layerId: 1 },
        pins: { 1: 'N_DISCH', 2: 'N_TRIG' },
      },
      {
        designator: 'C2',
        value: '10uF',
        lcscPart: 'C19702',
        module: 'timer',
        sch: { x: 800, y: -420, rotation: 90 },
        pcb: { xMil: 760, yMil: 450, angle: 90, layerId: 1 },
        pins: { 1: 'N_TRIG', 2: 'GND' },
      },
      {
        designator: 'C3',
        value: '10nF',
        lcscPart: 'C57112',
        module: 'timer',
        sch: { x: 940, y: -380, rotation: 90 },
        pcb: { xMil: 1180, yMil: 960, angle: 90, layerId: 1 },
        pins: { 1: 'N_CONT', 2: 'GND' },
      },
      {
        designator: 'C4',
        value: '100nF',
        lcscPart: 'C14663',
        module: 'timer',
        sch: { x: 940, y: -180, rotation: 90 },
        pcb: { xMil: 960, yMil: 1120, angle: 0, layerId: 1 },
        pins: { 1: '5V', 2: 'GND' },
      },
      {
        designator: 'R5',
        value: '1k',
        lcscPart: 'C21190',
        module: 'io',
        sch: { x: 1180, y: -220, rotation: 0 },
        pcb: { xMil: 1260, yMil: 689, angle: 90, layerId: 1 },
        pins: { 1: 'OUT_555', 2: 'LED_A' },
      },
      {
        designator: 'D1',
        value: 'RED_LED',
        lcscPart: 'C2286',
        module: 'io',
        sch: { x: 1180, y: -340, rotation: 0 },
        pcb: { xMil: 1260, yMil: 440, angle: 270, layerId: 1 },
        pins: { 1: 'LED_A', 2: 'GND' },
      },
      {
        designator: 'J2',
        value: 'HDR-4P-555',
        lcscPart: 'C124378',
        module: 'io',
        sch: { x: 1380, y: -260, rotation: 0 },
        pcb: { xMil: 1750, yMil: 689, angle: 90, layerId: 1 },
        pins: { 1: '5V', 2: 'OUT_555', 3: 'GND', 4: 'GND' },
      },
    ],
    constraints: { powerWidthMil, signalWidthMil: 10, clearanceMil: 6 },
  };
}

function buildI2cHubSpec({ projectName, widthMm, heightMm, powerWidthMil }) {
  return {
    projectName,
    title: 'USB Type-C I2C Dual Sensor Hub Board',
    domain: 'i2c-sensor-hub',
    board: { widthMm, heightMm, layers: 2 },
    modules: [
      { id: 'usb', title: '1. USB Type-C Input & LDO', schBox: { x1: 60, y1: -80, x2: 760, y2: -460 } },
      { id: 'i2c', title: '2. I2C Pull-Ups & Dual Sensor Headers', schBox: { x1: 800, y1: -80, x2: 1480, y2: -480 } },
    ],
    components: [
      {
        designator: 'J1',
        value: 'TYPE-C-16P',
        lcscPart: 'C2765186',
        module: 'usb',
        sch: { x: 200, y: -270, rotation: 0 },
        pcb: { xMil: 220, yMil: 689, angle: 270, layerId: 1 },
        pins: {
          A1B12: 'GND', B1A12: 'GND', 13: 'GND', 14: 'GND',
          A4B9: '5V', B4A9: '5V',
          A5: 'CC1', B5: 'CC2',
        },
      },
      {
        designator: 'R1',
        value: '5.1k',
        lcscPart: 'C23186',
        module: 'usb',
        sch: { x: 130, y: -410, rotation: 0 },
        pcb: { xMil: 470, yMil: 400, angle: 0, layerId: 1 },
        pins: { 1: 'CC1', 2: 'GND' },
      },
      {
        designator: 'R2',
        value: '5.1k',
        lcscPart: 'C23186',
        module: 'usb',
        sch: { x: 310, y: -410, rotation: 0 },
        pcb: { xMil: 470, yMil: 980, angle: 0, layerId: 1 },
        pins: { 1: 'CC2', 2: 'GND' },
      },
      {
        designator: 'C1',
        value: '10uF',
        lcscPart: 'C19702',
        module: 'usb',
        sch: { x: 430, y: -220, rotation: 90 },
        pcb: { xMil: 620, yMil: 980, angle: 90, layerId: 1 },
        pins: { 1: '5V', 2: 'GND' },
      },
      {
        designator: 'U1',
        value: 'AMS1117-3.3',
        lcscPart: 'C6186',
        module: 'usb',
        sch: { x: 560, y: -240, rotation: 0 },
        pcb: { xMil: 880, yMil: 689, angle: 0, layerId: 1 },
        pins: { 1: 'GND', 2: '3V3', 3: '5V', 4: '3V3' },
      },
      {
        designator: 'C2',
        value: '10uF',
        lcscPart: 'C19702',
        module: 'usb',
        sch: { x: 690, y: -220, rotation: 90 },
        pcb: { xMil: 1120, yMil: 1020, angle: 90, layerId: 1 },
        pins: { 1: '3V3', 2: 'GND' },
      },
      {
        designator: 'C3',
        value: '100nF',
        lcscPart: 'C14663',
        module: 'usb',
        sch: { x: 690, y: -380, rotation: 90 },
        pcb: { xMil: 1120, yMil: 350, angle: 90, layerId: 1 },
        pins: { 1: '3V3', 2: 'GND' },
      },
      {
        designator: 'R3',
        value: '4.7k',
        lcscPart: 'C23162',
        module: 'i2c',
        sch: { x: 920, y: -210, rotation: 0 },
        pcb: { xMil: 1320, yMil: 840, angle: 0, layerId: 1 },
        pins: { 1: '3V3', 2: 'I2C_SDA' },
      },
      {
        designator: 'R4',
        value: '4.7k',
        lcscPart: 'C23162',
        module: 'i2c',
        sch: { x: 920, y: -310, rotation: 0 },
        pcb: { xMil: 1320, yMil: 560, angle: 0, layerId: 1 },
        pins: { 1: '3V3', 2: 'I2C_SCL' },
      },
      {
        designator: 'R5',
        value: '1k',
        lcscPart: 'C21190',
        module: 'i2c',
        sch: { x: 920, y: -410, rotation: 0 },
        pcb: { xMil: 1320, yMil: 300, angle: 0, layerId: 1 },
        pins: { 1: '3V3', 2: 'LED_A' },
      },
      {
        designator: 'D1',
        value: 'RED_LED',
        lcscPart: 'C2286',
        module: 'i2c',
        sch: { x: 1080, y: -410, rotation: 0 },
        pcb: { xMil: 1520, yMil: 300, angle: 0, layerId: 1 },
        pins: { 1: 'LED_A', 2: 'GND' },
      },
      {
        designator: 'J2',
        value: 'HDR-I2C-A',
        lcscPart: 'C124378',
        module: 'i2c',
        sch: { x: 1280, y: -210, rotation: 0 },
        pcb: { xMil: 1750, yMil: 920, angle: 90, layerId: 1 },
        pins: { 1: '3V3', 2: 'GND', 3: 'I2C_SDA', 4: 'I2C_SCL' },
      },
      {
        designator: 'J3',
        value: 'HDR-I2C-B',
        lcscPart: 'C124378',
        module: 'i2c',
        sch: { x: 1280, y: -360, rotation: 0 },
        pcb: { xMil: 1750, yMil: 450, angle: 90, layerId: 1 },
        pins: { 1: '3V3', 2: 'GND', 3: 'I2C_SDA', 4: 'I2C_SCL' },
      },
    ],
    constraints: { powerWidthMil, signalWidthMil: 10, clearanceMil: 6 },
  };
}

function buildMcuMinSystemSpec({ projectName, widthMm, heightMm, powerWidthMil }) {
  return {
    projectName,
    title: 'CH32V003 RISC-V MCU Minimal System Board',
    domain: 'mcu-min-system',
    board: { widthMm, heightMm, layers: 2 },
    modules: [
      { id: 'pwr', title: '1. USB Type-C & 3.3V LDO', schBox: { x1: 40, y1: -60, x2: 740, y2: -480 } },
      { id: 'mcu', title: '2. CH32V003 MCU, 12MHz Crystal & Reset', schBox: { x1: 780, y1: -60, x2: 1760, y2: -620 } },
      { id: 'io', title: '3. SWIO Debug & I2C Headers', schBox: { x1: 1800, y1: -60, x2: 2220, y2: -480 } },
    ],
    components: [
      {
        designator: 'J1',
        value: 'TYPE-C-16P',
        lcscPart: 'C2765186',
        module: 'pwr',
        sch: { x: 180, y: -270, rotation: 0 },
        pcb: { xMil: 220, yMil: 787, angle: 270, layerId: 1 },
        pins: {
          A1B12: 'GND', B1A12: 'GND', 13: 'GND', 14: 'GND',
          A4B9: '5V', B4A9: '5V',
          A5: 'CC1', B5: 'CC2',
        },
      },
      {
        designator: 'R1',
        value: '5.1k',
        lcscPart: 'C23186',
        module: 'pwr',
        sch: { x: 110, y: -420, rotation: 0 },
        pcb: { xMil: 470, yMil: 460, angle: 0, layerId: 1 },
        pins: { 1: 'CC1', 2: 'GND' },
      },
      {
        designator: 'R2',
        value: '5.1k',
        lcscPart: 'C23186',
        module: 'pwr',
        sch: { x: 290, y: -420, rotation: 0 },
        pcb: { xMil: 470, yMil: 1110, angle: 0, layerId: 1 },
        pins: { 1: 'CC2', 2: 'GND' },
      },
      {
        designator: 'C1',
        value: '10uF',
        lcscPart: 'C19702',
        module: 'pwr',
        sch: { x: 400, y: -210, rotation: 90 },
        pcb: { xMil: 610, yMil: 1220, angle: 90, layerId: 1 },
        pins: { 1: '5V', 2: 'GND' },
      },
      {
        designator: 'U1',
        value: 'AMS1117-3.3',
        lcscPart: 'C6186',
        module: 'pwr',
        sch: { x: 520, y: -230, rotation: 0 },
        pcb: { xMil: 740, yMil: 787, angle: 0, layerId: 1 },
        pins: { 1: 'GND', 2: '3V3', 3: '5V', 4: '3V3' },
      },
      {
        designator: 'C2',
        value: '10uF',
        lcscPart: 'C19702',
        module: 'pwr',
        sch: { x: 650, y: -210, rotation: 90 },
        pcb: { xMil: 920, yMil: 1220, angle: 90, layerId: 1 },
        pins: { 1: '3V3', 2: 'GND' },
      },
      {
        designator: 'C3',
        value: '100nF',
        lcscPart: 'C14663',
        module: 'mcu',
        sch: { x: 860, y: -170, rotation: 90 },
        pcb: { xMil: 1160, yMil: 1220, angle: 90, layerId: 1 },
        pins: { 1: '3V3', 2: 'GND' },
      },
      {
        designator: 'U2',
        value: 'CH32V003F4P6',
        lcscPart: 'C5187096',
        module: 'mcu',
        sch: { x: 1300, y: -300, rotation: 0 },
        pcb: { xMil: 1420, yMil: 787, angle: 0, layerId: 1 },
        pins: {
          1: 'LED_DRIVE',
          4: 'NRST',
          5: 'XTAL_IN',
          6: 'XTAL_OUT',
          7: 'GND',
          9: '3V3',
          11: 'I2C_SDA',
          12: 'I2C_SCL',
          18: 'SWIO',
        },
      },
      {
        designator: 'Y1',
        value: '12MHz',
        lcscPart: 'C9002',
        module: 'mcu',
        sch: { x: 960, y: -330, rotation: 0 },
        pcb: { xMil: 1420, yMil: 300, angle: 0, layerId: 1 },
        pins: { 1: 'XTAL_IN', 2: 'GND', 3: 'XTAL_OUT', 4: 'GND' },
      },
      {
        designator: 'C4',
        value: '20pF',
        lcscPart: 'C1648',
        module: 'mcu',
        sch: { x: 860, y: -490, rotation: 90 },
        pcb: { xMil: 1230, yMil: 300, angle: 90, layerId: 1 },
        pins: { 1: 'XTAL_IN', 2: 'GND' },
      },
      {
        designator: 'C5',
        value: '20pF',
        lcscPart: 'C1648',
        module: 'mcu',
        sch: { x: 1050, y: -490, rotation: 90 },
        pcb: { xMil: 1610, yMil: 300, angle: 90, layerId: 1 },
        pins: { 1: 'XTAL_OUT', 2: 'GND' },
      },
      {
        designator: 'R3',
        value: '10k',
        lcscPart: 'C25804',
        module: 'mcu',
        sch: { x: 1250, y: -150, rotation: 0 },
        pcb: { xMil: 1080, yMil: 520, angle: 0, layerId: 1 },
        pins: { 1: '3V3', 2: 'NRST' },
      },
      {
        designator: 'SW1',
        value: 'RESET_SW',
        lcscPart: 'C318884',
        module: 'mcu',
        sch: { x: 1380, y: -530, rotation: 0 },
        pcb: { xMil: 740, yMil: 320, angle: 0, layerId: 1 },
        pins: { 1: 'NRST', 2: 'NRST', 3: 'GND', 4: 'GND' },
      },
      {
        designator: 'R4',
        value: '4.7k',
        lcscPart: 'C23162',
        module: 'io',
        sch: { x: 1890, y: -170, rotation: 0 },
        pcb: { xMil: 1780, yMil: 1180, angle: 0, layerId: 1 },
        pins: { 1: '3V3', 2: 'I2C_SDA' },
      },
      {
        designator: 'R5',
        value: '4.7k',
        lcscPart: 'C23162',
        module: 'io',
        sch: { x: 1890, y: -250, rotation: 0 },
        pcb: { xMil: 1780, yMil: 1040, angle: 0, layerId: 1 },
        pins: { 1: '3V3', 2: 'I2C_SCL' },
      },
      {
        designator: 'R6',
        value: '1k',
        lcscPart: 'C21190',
        module: 'mcu',
        sch: { x: 1550, y: -510, rotation: 0 },
        pcb: { xMil: 1120, yMil: 920, angle: 0, layerId: 1 },
        pins: { 1: 'LED_DRIVE', 2: 'LED_A' },
      },
      {
        designator: 'D1',
        value: 'RED_LED',
        lcscPart: 'C2286',
        module: 'mcu',
        sch: { x: 1680, y: -510, rotation: 0 },
        pcb: { xMil: 1120, yMil: 780, angle: 0, layerId: 1 },
        pins: { 1: 'LED_A', 2: 'GND' },
      },
      {
        designator: 'J2',
        value: 'HDR-SWIO',
        lcscPart: 'C124378',
        module: 'io',
        sch: { x: 2060, y: -190, rotation: 0 },
        pcb: { xMil: 2120, yMil: 1120, angle: 90, layerId: 1 },
        pins: { 1: '3V3', 2: 'GND', 3: 'SWIO', 4: 'NRST' },
      },
      {
        designator: 'J3',
        value: 'HDR-I2C',
        lcscPart: 'C124378',
        module: 'io',
        sch: { x: 2060, y: -370, rotation: 0 },
        pcb: { xMil: 2120, yMil: 460, angle: 90, layerId: 1 },
        pins: { 1: '3V3', 2: 'GND', 3: 'I2C_SDA', 4: 'I2C_SCL' },
      },
    ],
    constraints: { powerWidthMil: Math.min(powerWidthMil, 20), signalWidthMil: 10, clearanceMil: 6 },
  };
}

/**
 * Resolve a natural-language hardware wish into a structured, validated CircuitSpec IR
 * or return an explicit structured refusal if the domain/feature is outside supported scope.
 * @param {string} prompt
 * @param {{ domain?: string, projectName?: string, widthMm?: number, heightMm?: number, powerWidthMil?: number }} [overrides]
 */
export function resolveWishToSpec(prompt, overrides = {}) {
  const text = String(prompt || '').trim();
  if (!overrides.ignoreScopeCheck) {
    for (const rule of OUT_OF_SCOPE_PATTERNS) {
      if (rule.re.test(text)) {
        return {
          supported: false,
          code: 'UNSUPPORTED_DOMAIN',
          matchedConstraint: rule.label,
          reason: `请求包含超出当前窄域编译能力的约束 [${rule.label}]。JLC-Forge 专注于两层可打样板卡（Type-C 电源 / NE555 定时 / I2C 传感器扩展 / CH32V003 MCU 最小系统）及通用 .eprj3 DFM 审查修复，拒绝盲目臆造未验证封装或复杂高速板。`,
          supportedDomains: SUPPORTED_DOMAINS,
          suggestion: '请将需求收敛到受支持的 2 层窄域板卡，或提交已有 .eprj3 工程使用 jlc-forge review / repair。',
        };
      }
    }
  }

  const domain = inferDomainFromPrompt(text, overrides.domain);
  if (!domain) {
    return {
      supported: false,
      code: 'UNSUPPORTED_DOMAIN',
      reason: `未识别的领域 "${overrides.domain}"，受支持领域仅限: ${SUPPORTED_DOMAINS.join(', ')}`,
      supportedDomains: SUPPORTED_DOMAINS,
    };
  }

  const meta = DOMAIN_META[domain];
  const parsedSize = parseBoardDimensions(text, meta.defaultSize);
  const widthMm = Number.isFinite(overrides.widthMm) ? overrides.widthMm : parsedSize.widthMm;
  const heightMm = Number.isFinite(overrides.heightMm) ? overrides.heightMm : parsedSize.heightMm;
  const powerWidthMil = Number.isFinite(overrides.powerWidthMil)
    ? overrides.powerWidthMil
    : parsePowerWidth(text, domain === 'mcu-min-system' ? 20 : 22);
  const defaultSlug = domain.replace(/[^a-z0-9]+/gi, '_');
  const projectName = sanitizeSlug(overrides.projectName, defaultSlug);

  let spec;
  if (domain === 'typec-ldo-power') {
    spec = buildTypecLdoSpec({ projectName, widthMm, heightMm, powerWidthMil });
  } else if (domain === 'ne555-astable') {
    spec = buildNe555Spec({ projectName, widthMm, heightMm, powerWidthMil });
  } else if (domain === 'i2c-sensor-hub') {
    spec = buildI2cHubSpec({ projectName, widthMm, heightMm, powerWidthMil });
  } else {
    spec = buildMcuMinSystemSpec({ projectName, widthMm, heightMm, powerWidthMil });
  }

  const validation = validateCircuitSpec(spec);
  if (!validation.ok) {
    return {
      supported: false,
      code: 'SPEC_VALIDATION_FAILED',
      reason: validation.errors.join('; '),
      validation,
    };
  }

  return {
    supported: true,
    spec,
    validation,
  };
}
