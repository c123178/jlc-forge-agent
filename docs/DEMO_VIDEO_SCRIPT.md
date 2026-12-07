# JLC-Forge（立创智板）参赛演示视频分镜脚本（约 4 分钟）

> 发布必填话题标签：`#嘉立创EDA AI生态热身赛`

## 镜头 1：场景、痛点与定位（0:00 – 0:45）
* **画面**：展示传统 AI“许愿画板”三大翻车案例截图（满屏 90° 直角与微段、器件碰撞、占位料号 `C99000xxxx`、改版丢 UUID）+ JLC-Forge 架构图（薄 AI 意图解析 + 厚确定性 `.eprj3` 引擎 + 官方 `lceda-pro` CLI）。
* **旁白要点**：介绍 **JLC-Forge（立创智板）** 定位——不是只靠 Prompt 碰运气的玩具脚本，而是聚焦 **4 类 2 层窄域板卡许愿生成** + **约束保留增量改版** + **面向任意 `.eprj3` 工程的产线级 DFM 审查与原地自修复** Skill。

## 镜头 2：案例 N1 & N2 — 一句话“许愿”生成真实可打样工程（0:45 – 1:45）
* **操作演示（终端 + 嘉立创EDA 专业版）**：
  1. 执行 `node bin/jlc-forge.mjs doctor --pretty` 展示连接本机 `JLCEDA Pro 4.1.126`；
  2. 执行 `node bin/jlc-forge.mjs wish "做一个40x25mm的Type-C 5V转3.3V电源模块" --out D:\CodexData\tmp\demo-n1 --online-bom`；
  3. 再执行 MCU 最小系统板：`node bin/jlc-forge.mjs wish "做一个60x40mm的CH32V003 MCU最小系统板" --out D:\CodexData\tmp\demo-n2`；
  4. 展示原理图分框、`45°` 走线、晶振双面 `NO_POURS` 禁铺铜区、`lceda-pro format validate` `0 Error` 及实时嘉立创基础库 BOM。

## 镜头 3：案例 N3 — 约束保留增量改版 ECO（1:45 – 2:20）
* **操作演示**：
  * 执行 `node bin/jlc-forge.mjs revise D:\CodexData\tmp\demo-n1 --prompt "将板框扩板至48x30mm，5V电源线加宽至26mil，版本REV 1.1"`；
  * 展示输出的 `eco-report.md`：原工程 `schematicUuid`/`pcbUuid` 与 `10/10` 未改动器件坐标全部保留，板框扩至 `48x30mm`，`5V` 全线统一加宽至 `26mil` 并通过严格格式与 DFM 门禁。

## 镜头 4：异常与边界处理实测（E1 缺陷清零 / E2 拒绝盲修 / E3 超纲拒答）（2:20 – 3:25）
* **操作演示**：
  1. **E1 原地自修**：对 `case-e1-defective-board` 副本运行 `review`（亮出 7 项缺陷）→ 运行 `repair` → 复检归零（`0 Error 0 Warning`）并输出 Before/After 报告；
  2. **E2 拒绝盲修**：对 `case-e2-collision-board` 运行 `repair`，展示系统精确报出 `PCB-005`（`C2/C3` 碰撞）与 `SCH-001`（`J1` 断线）坐标但绝不移动器件或瞎连线；
  3. **E3 安全拒答**：输入 `"设计一块8层DDR5服务器主板并跑SPICE电磁热仿真"`，触发 `UNSUPPORTED_DOMAIN` 安全拦截。

## 镜头 5：跨厂商实测与立项目标对照收尾（3:25 – 4:00）
* **画面**：运行 `node examples/run-all-cases.mjs`（`6/6 PASS`）与 `npm test`（`11/11 PASS`），展示 `eval/compatibility-matrix.md`（OpenAI `gpt-6.2-astra` `3/3`、Anthropic `claude-opus-5-5` `3/3` 实测通过及其余 9 个就绪适配器）与 `ACCEPTANCE.md`（T1–T5 `100%` 达成）。
* **结尾**：提醒完整复现步骤与 `#嘉立创EDA AI生态热身赛` 开源仓库链接。
