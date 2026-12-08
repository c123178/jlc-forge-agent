# JLC-Forge（立创智板）

面向**嘉立创EDA专业版（`.eprj3`）**的命令行工具与 AI Agent Skill：支持常见 2 层板生成、保留约束的增量改版，以及面向任意 `.eprj3` 工程的产线 DFM 审查与自动修复。

> 零外部 npm 依赖，基于 Node.js ESM 与嘉立创EDA专业版官方 CLI（`lceda-pro`）构建。

---

## 主要功能

- **常见 2 层板生成（`wish`）**：聚焦 4 类高频硬件模块（Type-C 5V→3.3V 电源板、`NE555` 脉冲闪烁板、`I2C` 双传感器扩展板、`CH32V003` MCU 最小系统）。所有元件严格引用真实立创编号与系统库 3.0 符号/封装（已校验 22 颗常用立创基础库/高频器件），自动输出分区原理图、双层 45° 避障走线、晶振双面禁铺铜区与双面 `GND` 铺铜，并经过严格 `lceda-pro format validate`。
- **增量改版（`revise`）**：在已有 `.eprj3` 工程上原地调整板框尺寸、加宽指定电源网络走线、升级基础库阻容或更新丝印版本号，保留原工程 UUID 与未改动器件坐标；若缩板会裁切器件或加宽导致线距低于 `6 mil`，直接拒绝写入并报错。
- **通用 DFM 审查与原地修复（`review` / `repair`）**：适用于**任意** `.eprj3` 工程，支持可配置规则（`--rules`）及立创公共 SMT 实时库存/基础库查核。
  - **自动修复**：`90°` 拐角 45° 倒角、`<4 mil` 退化微段合并、中途线宽突变统一、电源线瓶颈加宽（按 IPC-2221 载流标准）、晶振补全双面 `NO_POURS` 禁铺铜区、缺失位号（`R?`）与孤立网络拼写纠正；写入前自动创建快照，校验不通过立即回滚。
  - **人工拦截**：同面器件实体碰撞（`PCB-005`）、不同网络短路/间距不足（`PCB-006`）、阻容感表层下方穿线（`PCB-004`）、原理图悬空引脚（`SCH-001`）只输出精准坐标与位号，不做盲修。

---

## 环境要求与快速开始

### 环境依赖
- **Node.js**：`>= 20.0.0`（无需执行 `npm install`）
- **嘉立创EDA专业版**：`>= 4.1.70`（[官方下载](https://lceda.cn/page/download)，实测 `4.1.126`）

### 安装与自检

```bash
git clone https://github.com/c123178/jlc-forge-agent.git
cd jlc-forge-agent

# 检查本地 lceda-pro CLI 连通性
node bin/jlc-forge.mjs doctor --pretty
```

> **提示**：嘉立创EDA CLI 对工程目录路径较敏感，建议使用短纯英文且不含空格的路径（例如 `./out/demo_pwr`）。

### 常用命令

```bash
# 1. 生成一块 40x25mm Type-C 5V 转 3.3V 电源板（含立创 SMT 实时选料检查）
node bin/jlc-forge.mjs wish "做一个40x25mm的Type-C 5V转3.3V电源模块" --out ./out/typec_pwr --online-bom

# 2. 对已有工程做增量改版（扩板至 48x30mm，5V 走线加宽至 26mil，丝印标注 REV 1.1）
node bin/jlc-forge.mjs revise ./out/typec_pwr --prompt "将板框扩板至48x30mm，5V电源线加宽至26mil，版本REV 1.1"

# 3. 检查并自动修复任意 .eprj3 工程中的常见 DFM 问题
node bin/jlc-forge.mjs review <path-to-eprj3-dir> --online-bom --out review.md
node bin/jlc-forge.mjs repair <path-to-eprj3-dir> --out repair-report.md

# 4. 批量校验 .eprj3 工程所有原理图/PCB 文件格式
node bin/jlc-forge.mjs validate <path-to-eprj3-dir>
```

---

## 测试与验证样例

仓库内置 6 组独立测试样例（3 组正常生成/改版 + 3 组缺陷/异常边界）及单元测试：

```bash
# 运行全部单元测试与集成测试（11/11 通过）
npm test

# 一键运行 N1-N3 与 E1-E3 全部 6 组独立验证案例
node examples/run-all-cases.mjs
```

| 样例 | 说明 | 预期与实测结果 |
| :--- | :--- | :--- |
| **N1** | 生成 40×25mm Type-C 电源板 | 输出 10 颗真实立创器件、54 条 45° 走线，格式校验与 DFM 均 `0` 错误 |
| **N2** | 生成 NE555 闪烁板 + CH32V003 最小系统 | 自动生成分区原理图、双层 45° 布线与晶振双面 `NO_POURS` 禁铺铜区，`0` 错误 |
| **N3** | 对 N1 扩板 48×30mm 并加宽 `5V` 至 `26mil` | 原工程 UUID 与 `10/10` 器件坐标完全保留，复检 `0` 错误 |
| **E1** | 修复 `examples/fixtures/case-e1-defective-board` | 自动识别 `SCH-002/003`、`PCB-001/002/003`、`PWR-001`、`XTAL-001` 共 7 处问题并原地清零 |
| **E2** | 检查 `examples/fixtures/case-e2-collision-board` | 准确拦截 `C2/C3` 碰撞（`PCB-005`）与原理图悬空引脚（`SCH-001`），原器件坐标保持不变 |
| **E3** | 占位料号与超纲需求拦截 | 检出占位料号 `C990001234`（`BOM-001`）；输入 8 层 DDR5 / SPICE 需求返回 `UNSUPPORTED_DOMAIN` |

---

## 多模型支持

通过统一提示词与 JSON Schema 评测脚本，在同一 3 项基准任务（`wish-intent`、`revise-eco`、`scope-and-triage`）下可对接多家主流模型（详见 [compatibility-matrix.md](./eval/compatibility-matrix.md)）：

| 厂商 | 实测 / 默认模型 | 验证状态 | 结果与复现命令 |
| :--- | :--- | :---: | :--- |
| **OpenAI** | `gpt-6.2-astra` (`codex-cli`) | ✅ 已实测 | `3/3` · [openai.json](./eval/logs/openai.json) · `node bin/jlc-forge.mjs eval --vendors openai` |
| **Anthropic** | `claude-opus-5-5` (`claude-cli`) | ✅ 已实测 | `3/3` · [anthropic.json](./eval/logs/anthropic.json) · `node bin/jlc-forge.mjs eval --vendors anthropic` |
| DeepSeek / Gemini / Qwen / 智谱 / Kimi / 豆包 / MiniMax / 混元 / Ollama | 各厂商对应默认模型 | 🔧 已提供适配器 | 配置对应 API Key 后运行 `node bin/jlc-forge.mjs eval --vendors <id>` |

---

## 使用边界

- `wish` 生成当前专注于上述 4 类常见 2 层模块，不涉及多高速总线（DDR/PCIe）、BGA 扇出、射频微波或 SPICE/电磁热仿真（官方 CLI 暂不开放仿真功能）。
- 默认执行本地确定性 DFM 与几何间距检查；如需在离线工程中联动客户端内置 `eda.pcb_Drc`（`--native-drc`），可在嘉立创EDA 客户端处于半离线/离线模式时启用。

---

## 文档与说明

- Agent Skill 接入说明：[SKILL.md](./SKILL.md) · MCP 示例配置：[.mcp.json.example](./.mcp.json.example)
- 功能验收对照表：[ACCEPTANCE.md](./ACCEPTANCE.md) · 通用性与复现说明：[docs/REUSABILITY_AND_MIDTERM.md](./docs/REUSABILITY_AND_MIDTERM.md) · 演示脚本：[docs/DEMO_VIDEO_SCRIPT.md](./docs/DEMO_VIDEO_SCRIPT.md)
- 本项目同时参与 `#嘉立创EDA AI生态热身赛`，采用 [MIT License](./LICENSE) 开源。
