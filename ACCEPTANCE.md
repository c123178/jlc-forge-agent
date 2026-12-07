# 目标验收表（Acceptance Matrix）

对应 `PROPOSAL.md` 中 T1–T5 核心目标与 N1–N3 / E1–E3 验收样例的最终达成情况追踪表。

## 一、核心目标验收表（加权总计 100%，结项门槛 ≥ 80%，当前达成 100%）

| 编号 | 权重 | 目标项 | 状态 | 实测验证命令 / 证据位置 |
| :---: | :---: | :--- | :---: | :--- |
| **T1** | 15% | 官方 `lceda-pro` CLI 双引擎封装与 `.eprj3` V3 解析器 | ✅ **100% 达成** | `node bin/jlc-forge.mjs doctor --pretty`；`tests/m1-cli-parser.test.mjs`（实测 `JLCEDA Pro 4.1.126` 与官方 `blink` 样例） |
| **T2** | 25% | 产线级 DFM & Design Review 规则引擎（含 SMT 实时库存） | ✅ **100% 达成** | `src/review/engine.mjs`（13 类规则含 `FMT-001`, `DRC-001`, `SCH-001..004`, `PCB-001..006`, `PWR-001`, `XTAL-001`, `BOM-001`）+ `src/bom/jlc-smt.mjs` 实测立创公共 SMT API |
| **T3** | 20% | 事务性原地自动修复闭环与 Before/After 报告 | ✅ **100% 达成** | `src/eprj3/writer.mjs` + `src/fixer/repair.mjs`；`tests/m2-review-repair.test.mjs` 实测错误自动回滚、7 类安全缺陷清零及 `E2` 碰撞拒绝盲修 |
| **T4** | 20% | 窄域“许愿式”端到端生成与约束保留增量改版 | ✅ **100% 达成** | `src/compiler/{spec-schema,wish-compiler,revise-engine}.mjs`；`tests/m3-wish-revise.test.mjs` 实测 4 类窄域板卡生成、`lceda-pro format validate` 严格 `0 Error` 及 ECO 改版 |
| **T5** | 20% | 跨宿主 `SKILL.md` + 3+ 测试案例 + 多厂商模型横评日志 | ✅ **100% 达成** | `SKILL.md` v1.0.0；`node examples/run-all-cases.mjs`（**6/6 PASS**）；`eval/compatibility-matrix.md`（OpenAI `gpt-6.2-astra` `3/3` 与 Anthropic `claude-opus-5-5` `3/3` 实测通过并附 `eval/logs/`，其余 9 个主流适配已就绪待配 Key） |

---

## 二、标准测试案例验收结果（正常 3 + 异常 3，全部实测 6/6 PASS）

| 用例编号 | 类型 | 用例简述 | 状态 | 实测结果摘要 | 复现命令 |
| :---: | :---: | :--- | :---: | :--- | :--- |
| **N1** | 正常 | 一句话生成 40×25mm Type-C 5V→3.3V 电源模块（真实基础库料号） | ✅ **PASS** | `components=10, tracks=54, fmtErr=0, dfmErr=0` | `node examples/run-all-cases.mjs` / `node bin/jlc-forge.mjs wish "做一个40x25mm的Type-C 5V转3.3V电源模块" --out D:\CodexData\tmp\n1` |
| **N2** | 正常 | 一句话生成 NE555 扩展板 + CH32V003 MCU 最小系统（含晶振禁铺铜与分区原理图） | ✅ **PASS** | `NE555 err=0, MCU err=0, keepoutRegions=2` | `node bin/jlc-forge.mjs wish "做一个60x40mm的CH32V003 MCU最小系统板" --out D:\CodexData\tmp\n2` |
| **N3** | 正常 | 已有工程约束保留增量改版（扩板 48×30mm + 5V 加宽至 26mil + REV 1.1） | ✅ **PASS** | `uuidPreserved=true, untouched=10/10, afterErr=0` | `node bin/jlc-forge.mjs revise D:\CodexData\tmp\n1 --prompt "将板框扩板至48x30mm，5V电源线加宽至26mil，版本REV 1.1"` |
| **E1** | 异常 | 7 类典型产线缺陷工程自动诊断、原地修复并复验清零 | ✅ **PASS** | `before=7(err=4,warn=3) -> after=0, actions=46` | `node bin/jlc-forge.mjs repair examples/fixtures/case-e1-defective-board`（建议在副本上运行） |
| **E2** | 异常 | 实体碰撞（`PCB-005`）与原理图断线（`SCH-001`）精确拦截、拒绝盲修 | ✅ **PASS** | `blockedRules=[SCH-001,PCB-005], coordsUntouched=true` | `node bin/jlc-forge.mjs review examples/fixtures/case-e2-collision-board` |
| **E3** | 异常 | 占位料号 `C990001234`（`BOM-001`）降级 + 超纲 DDR5/SPICE 需求安全拒答 | ✅ **PASS** | `BOM-001=true, outOfScope=UNSUPPORTED_DOMAIN` | `node bin/jlc-forge.mjs review examples/fixtures/case-e3-placeholder-board` |
