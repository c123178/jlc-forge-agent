# JLC-Forge（立创智板）工具通用性与中期复现报告

> 本文档专用于回应赛事评审对**「通用性（Generalizability）：核心工具、规则或工作流能否复用于多个不同工程/板型/缺陷案例，明确输入、EDA 操作、输出与验收方法，并给出异常处理证据」**的核心要求。

---

## 一、垂直而可迁移的通用架构设计

JLC-Forge 采用 **「工程无关的通用审计/修复底座 + CircuitSpec IR 驱动的多板型编译器」** 架构：

1. **通用审计与修复引擎（100% 与具体电路板无关）**：
   - `src/eprj3/parser.mjs` 与 `src/eprj3/writer.mjs` 面向任意 V3 `.eprj3` 工程，自动还原任意原理图页数、Union-Find 网表、SMD/TH 旋转焊盘框、导线/过孔/铺铜/禁铺铜区。
   - `src/review/rules-config.mjs`、`src/review/engine.mjs` 与 `src/fixer/repair.mjs` 规则全参数化可配（`--rules <custom.json>`），无需硬编码特定工程即可应用于公式电源板、定时电路、传感器扩展板、MCU 系统板或开发者手工绘制的任意 `.eprj3` 工程。
2. **IR 驱动的窄域编译器（复用同一编译流水线）**：
   - `typec-ldo-power`、`ne555-astable`、`i2c-sensor-hub`、`mcu-min-system` 四类完全不同拓扑的板卡**共用同一套** `compileCircuitSpec`（真实 3.0 器件嵌入 → 模块化分区原理图与全引脚扇出 → 八方向 45° 双层 A* 避障布线 → 晶振自动 `NO_POURS` → 双面实心 `GND` 铺铜 → `lceda-pro format validate` 严格门禁）。

---

## 二、适用范围与异常拒答边界清单

| 场景类别 | 本项目策略 | 验证模块 |
| :--- | :--- | :--- |
| 任意 `.eprj3` 的 13 规则 DFM 审查 & SMT 库存查核 | ✅ **全面支持** | `reviewProject` + `auditProjectBom` |
| 安全工艺缺陷（90° 拐角、微段、线宽突变、电源瓶颈、缺晶振禁铺铜、未分配位号、`NRSTT->NRST` 单点拼写） | ✅ **快照后原地修复并复验清零** | `repairProject` + `transactionalModifyProject` |
| 4 类窄域 2 层板生成 & 约束保留 ECO 改版 | ✅ **真实立创料号端到端编译，严格 0 Error** | `compileWish` + `reviseProject` |
| 高风险物理/电气冲突（`PCB-005` 碰撞、`SCH-001` 断线、`UNSAFE_RESIZE` 缩板裁切、`UNSAFE_WIDEN_NET` 间距不足） | ⛔ **精准定位并拒绝盲修**，保证原坐标与 UUID 不被破坏 | `repairProject` + `reviseProject` |
| 超纲硬件需求（DDR5、PCIe、BGA、高频射频雷达、>4 层主板、SPICE/电磁热仿真） | ⛔ **`UNSUPPORTED_DOMAIN` 结构化拒答**，不臆造假工程 | `resolveWishToSpec` |
| 非商城占位料号（`C99000xxxx`）或离线状态 | ⚠️ **`BOM-001` 警告 + 缓存/离线优雅降级** | `auditProjectBom` |

---

## 三、3+ 组独立工程的一键复现命令与实测证据

### 一键批量复现命令（运行全部 6 项独立工程）

```bash
node examples/run-all-cases.mjs
```

### 各独立案例实测输出摘要

1. **案例 1 — Type-C 5V→3.3V 电源模块生成（`N1`）与扩板/线宽增量改版（`N3`）**
   - 命令：
     - `node bin/jlc-forge.mjs wish "做一个40x25mm的Type-C 5V转3.3V电源模块" --out D:\CodexData\tmp\case1`
     - `node bin/jlc-forge.mjs revise D:\CodexData\tmp\case1 --prompt "将板框扩板至48x30mm，5V电源线加宽至26mil，版本REV 1.1"`
   - 实测结果：生成 10 颗真实立创零件与 54 条 45° 走线；`P1.esch2` 与 `PCB1.epcb2` 严格 `lceda-pro format validate` 均 `0 Error`，DFM Review `0 Error / 0 Warning`；改版后 `boardUuid`/`schematicUuid`/`pcbUuid` 及 `10/10` 器件坐标 `100%` 保留，`5V` 全线统一加宽至 `26 mil` 且复验 `0 Error`。
2. **案例 2 — 多晶振 MCU 最小系统与 NE555 定时板（`N2`，跨工程复用同一编译与校验链）**
   - 命令：
     - `node bin/jlc-forge.mjs wish "做一个60x40mm的CH32V003 MCU最小系统板（含12MHz晶振）" --out D:\CodexData\tmp\case2-mcu`
   - 实测结果：自动包含 `CH32V003F4P6`（TSSOP-20）与 `12MHz` 晶振 `Y1`，自动注入 Layer 1 & Layer 2 两层 `NO_POURS`（`prohibitType=["COPPER","FILL"]`）禁铺铜区，过孔跨层绕开电容电感电阻下方（`PCB-004=0`）并保证全板不同网络间距（`PCB-006=0`），严格 `format validate` `0 Error`。
3. **案例 3 — 已有缺陷/冲突/占位工程通用诊断、原地自修与安全拒修（`E1`、`E2`、`E3`）**
   - 独立开源基准 + 三套已提交异常固件：
     - `examples/fixtures/case-e1-defective-board`：修复前检出 **7 类缺陷**（`SCH-002`, `SCH-003`, `PCB-001`, `PCB-002`, `PCB-003`, `PWR-001`, `XTAL-001`）→ `node bin/jlc-forge.mjs repair` 自动执行 46 项原子修订并生成 Before/After 报告 → 复检 **`0 Error / 0 Warning`**，严格格式校验通过。
     - `examples/fixtures/case-e2-collision-board`：准确检出 `PCB-005`（`C2` 与 `C3` 同面实体碰撞）和 `SCH-001`（`J1.A1B12` 悬空断线），`repair` 拒绝盲修、`C2` 坐标纹丝不动（`coordsUntouched=true`）。
     - `examples/fixtures/case-e3-placeholder-board`：检出占位料号 `C990001234`（`BOM-001`），超纲需求 `"8层DDR5服务器主板+SPICE"` 返回 `UNSUPPORTED_DOMAIN`。
4. **跨工程自动化单元测试（11/11 全部通过）**
   - 命令：`npm test`（`tests/*.test.mjs`，包含官方 `blink` 示例与上述 M1–M4 全部集成测试）。
