# JLC-Forge（立创智板）

> `#嘉立创EDA AI生态热身赛` — 面向**窄域量产板卡的许愿式 PCB 生成、约束保留增量改版与通用 `.eprj3` 产线级 DFM 原地自修复** AI Agent Skill 与确定性工程引擎（**AI Agent 赛道**，立项已通过）。

[立项申报书 (PROPOSAL.md)](./PROPOSAL.md) · [目标验收表 (ACCEPTANCE.md)](./ACCEPTANCE.md) · [通用性与中期复现报告 (docs/REUSABILITY_AND_MIDTERM.md)](./docs/REUSABILITY_AND_MIDTERM.md) · [Agent Skill 规范 (SKILL.md)](./SKILL.md) · [演示脚本 (docs/DEMO_VIDEO_SCRIPT.md)](./docs/DEMO_VIDEO_SCRIPT.md)

---

## 一、核心痛点与设计理念

1. **许愿画板 ≠ 能打样**：LLM 直接拼凑复杂 `.eprj3` 坐标与非标封装极易断线、器件 0 库存或满屏 90° 直角；
2. **改版容易破坏已有约束**：硬件工程 80% 属于增量 ECO 改版，需要保留原工程名、UUID 与未受影响器件位置；
3. **默认 DRC 漏检产线与成本坑**：如 `90°`/`<125°` 锐角残铜、中途线宽突变、R/C/L 本体下方表层穿线、晶振缺双面 `NO_POURS` 禁铺铜区、电源瓶颈线宽、不同网络间距不足与占位/收费扩展库料号。

> **关键原则（真实可打样与通用可复用）**：
> - **零件 100% 来自本机 `JLCEDA Pro 4.1.126` 系统库源码 + 立创公共 SMT 实时校验**（22 颗已认证高频基础/低成本器件沉淀于 `src/library/official-cache/parts.json`），严禁臆造自定义封装或使用 0 库存/占位料号。
> - **工程无关的通用 DFM / 自修复内核**：`review` 与 `repair` 直接作用于**任意** V3 `.eprj3` 工程，且严格区分“安全原地自动修复”与“物理冲突/断线拒绝盲修”。

---

## 二、系统架构（薄 AI 意图层 + 厚确定性引擎 + 官方 CLI 双验证）

```text
自然语言许愿 / ECO 改版 / Review 请求
   │
   ▼  [Agent Skill 层 — SKILL.md + 多厂商 Adapter (llm-runner.mjs)]
范围门禁 (支持 4 窄域 / 超纲 DDR5·RF·SPICE 直接拒答 UNSUPPORTED_DOMAIN)
   │
   ▼  [确定性 V3 工程引擎 — 零外部 npm 依赖]
 ├─ wish-compiler.mjs : 模块分区原理图 + 真实 LCSC 3.0 库 + 双层 45° A* 避障走线 + 晶振禁铺铜 + GND 铺铜
 ├─ revise-engine.mjs : 缩板/加宽安全性预检 + 快照事务原位改版 + UUID/器件保留 + eco-report
 └─ review / repair   : 13 规则产线级审计 + 嘉立创 SMT 库存 + 快照回滚原地修复
   │
   ▼  [嘉立创EDA专业版官方门禁]
lceda-pro format validate (严格模式 0 Error) + (HALF_OFFLINE 下) Headless eda.pcb_Drc.checkDetailed
```

---

## 三、快速安装与实测运行命令

### 1. 运行环境要求
- **Node.js**：`>= 20.0.0`（零第三方 `npm install` 依赖）
- **嘉立创EDA专业版桌面客户端**：`>= 4.1.70`（实测验证版本：`4.1.126.e878aa07`）[官方下载](https://lceda.cn/page/download)

### 2. 一键全量测试与 6 组独立验收病例

```bash
cd jlc-forge-agent

# 1. 检测本机 lceda-pro CLI 状态
node bin/jlc-forge.mjs doctor --pretty

# 2. 运行全部自动化单测与集成测试（M1-M4，11/11 PASS）
npm test

# 3. 一键运行全部 6 组独立验收病例（N1-N3 + E1-E3，输出至 D:\CodexData\tmp\jlc-forge-cases）
node examples/run-all-cases.mjs
```

### 3. 日常开发常用命令

```bash
# 一句话生成完整 Type-C 5V->3.3V 电源模块 / CH32V003 最小系统 / NE555 板 / I2C 扩展板
node bin/jlc-forge.mjs wish "做一个40x25mm的Type-C 5V转3.3V电源模块" --out D:\CodexData\tmp\demo-pwr --online-bom

# 已有工程约束保留增量改版（安全扩板 + 电源加宽 + 丝印版本）
node bin/jlc-forge.mjs revise D:\CodexData\tmp\demo-pwr --prompt "将板框扩板至48x30mm，5V电源线加宽至26mil，版本REV 1.1"

# 任意 .eprj3 工程产线级 DFM 审查与事务性原地自动修复
node bin/jlc-forge.mjs review <path-to-eprj3-dir> --online-bom --out review.md
node bin/jlc-forge.mjs repair <path-to-eprj3-dir> --out repair-report.md
```

---

## 四、6 组独立验收病例概览（详情见 [ACCEPTANCE.md](./ACCEPTANCE.md)）

* **N1（Type-C 5V→3.3V 电源板）**：10 颗真实器件、54 条 45° 走线，严格 `format validate` `0 Error`，DFM `0 Error`。
* **N2（NE555 + CH32V003 MCU 最小系统）**：含 12MHz 晶振与双层 `NO_POURS` 禁铺铜区，分区原理图全引脚扇出，严格 `format validate` `0 Error`。
* **N3（增量 ECO 改版）**：保留原 UUID 与 `10/10` 器件坐标，`40×25mm → 48×30mm`，`5V → 26mil`，复验 `0 Error`。
* **E1（7 类产线缺陷自动清零）**：从 `7` 项违例（`SCH-002/003`, `PCB-001/002/003`, `PWR-001`, `XTAL-001`）原地自动修复并复验至 `0 Error / 0 Warning`。
* **E2（危险冲突拒绝盲修）**：对同面器件碰撞（`PCB-005`）与原理图悬空断线（`SCH-001`）拒绝盲改，保持原坐标完好。
* **E3（占位料号降级 + 超纲拒答）**：检测 `C990001234`（`BOM-001`），对 8 层 DDR5 / SPICE 需求返回 `UNSUPPORTED_DOMAIN`。

---

## 五、跨厂商多模型兼容性实测结果（[compatibility-matrix.md](./eval/compatibility-matrix.md)）

同一作品版本下，针对同一组 3 项基准任务（`wish-intent` / `revise-eco` / `scope-and-triage`）的实测与适配情况：

| 模型厂商 | 实测/默认模型 | 状态 | 实测得分 | 可复现日志 / 命令 |
| :--- | :--- | :---: | :---: | :--- |
| **OpenAI** | `gpt-6.2-astra` (`codex-cli`) | ✅ **实测通过** | **3/3** | [openai.json](./eval/logs/openai.json) · `node bin/jlc-forge.mjs eval --vendors openai` |
| **Anthropic (Claude)** | `claude-opus-5-5` (`claude-cli`) | ✅ **实测通过** | **3/3** | [anthropic.json](./eval/logs/anthropic.json) · `node bin/jlc-forge.mjs eval --vendors anthropic` |
| DeepSeek / Google / 通义千问 / 智谱 / Kimi / 豆包 / MiniMax / 腾讯混元 / Ollama | 对应默认模型 | ⏳ **已适配待测**（未配本地 Key，不伪造实测） | — | 配置对应环境变量后执行 `node bin/jlc-forge.mjs eval --vendors <id>` |

---

## 六、已知边界与诚实说明

1. 官方 `lceda-pro` CLI 目前不支持运行 SPICE 仿真、PCB 电磁/热场仿真及 3D 光追渲染，本工具对此类需求明确安全拒答。
2. 当本机嘉立创EDA客户端处于全在线（`ONLINE`）模式时，为不干扰用户正在打开的云端/在线标签页，`review` 不会强行切换客户端模式，原生 `eda.pcb_Drc` 将优雅降级并由本地确定性铜皮间距引擎（`PCB-006`）执行短路与安全间距核验；切换客户端至 `HALF_OFFLINE` 后可自动联动原生 Headless DRC。

---

## 七、开发里程碑（全部完成）

- [x] **M1**：立项申报与验收矩阵、跨宿主 `SKILL.md`、官方 `lceda-pro` CLI 封装、V3 `.eprj3` 全量解析器
- [x] **M2**：13 规则通用 DFM & Design Review 引擎 + 嘉立创公共 SMT 实时库存查核 + 事务性原地自动修复闭环
- [x] **M3**：22 颗真实立创 3.0 器件源码库、`CircuitSpec` IR、4 类窄域 45° 编译生成器与约束保留 ECO 改版引擎
- [x] **M4**：`examples/fixtures/` 3 套异常工程 + 6 组独立验收案例 + 跨厂商 11 模型适配器与真实评测日志
- [x] **M5**：`SKILL.md` v1.0.0、`.mcp.json.example`、通用性与中期复现报告、演示视频脚本及终审验收

---

**License**: MIT
