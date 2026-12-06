# JLC-Forge（立创智板）

> `#嘉立创EDA AI生态热身赛` — 面向**窄域量产板卡的许愿式 PCB 生成、约束保留增量改版与产线级 DFM 原地自修复** Agent Skill 与确定性工程引擎（AI Agent 赛道）。

[立项申报书 (PROPOSAL.md)](./PROPOSAL.md) · [目标验收表 (ACCEPTANCE.md)](./ACCEPTANCE.md) · [Agent Skill 规范 (SKILL.md)](./SKILL.md)

---

## 一、解决什么问题？

1. **许愿画板不等于能打样**：普通 AI 直接手写底层格式或坐标极易出现断线、器件停产、PCB 碰撞与满屏 90° 直角；
2. **改版容易破坏已有约束**：实际研发 80% 是增量改版，需要保留原工程名称、UUID 与已锁定模块；
3. **默认 DRC 漏检产线与成本坑**：如 `90°`/`<125°` 锐角残铜、中途线宽突变、R/C/L 本体下方表层穿线、晶振缺真实 `NO_POURS` 禁铺铜区、大电流线宽不足、选料用 `C99000xxxx` 占位号或 0 库存料。

## 二、核心架构（薄 AI 编排 + 厚确定性引擎）

```text
自然语言许愿 / 改版 / Review 请求
   │
   ▼  [Agent Skill 层 — SKILL.md，兼容 Claude Code / Codex / Trae / Qoder 等]
紧凑 Circuit Spec IR / 修复策略决策
   │
   ▼  [确定性编译与 DFM 引擎 — 零格式幻觉]
原生 .eprj3 V3 解析/写入 ──▶ 产线级 Design Review ──▶ 事务性原地自动修复
   │                                                      │
   ▼                                                      ▼
lceda-pro format validate + Headless 原生 DRC (0 Error 闭环)
```

---

## 三、环境准备与安装

### 1. 运行环境要求
- **Node.js**：`>= 20.0.0`（零外部 npm 运行时依赖，开箱即用）
- **嘉立创EDA专业版桌面客户端**：`>= 4.1.70`（内置 `lceda-pro` CLI 与 `format validate` / `open --headless` / `--mcp`）[官方下载](https://lceda.cn/page/download)

### 2. 快速体验（M1 当前可用命令）

```bash
# 1. 进入仓库目录
cd jlc-forge-agent

# 2. 检查本机嘉立创EDA专业版 CLI 环境与连通状态
node bin/jlc-forge.mjs doctor

# 3. 解析并检查任意 .eprj3 工程结构（以官方示例 blink 为例）
node bin/jlc-forge.mjs inspect <path-to-eprj3-dir>

# 4. 调用官方 lceda-pro format validate 批量校验工程全部文档
node bin/jlc-forge.mjs validate <path-to-eprj3-dir> --lenient

# 5. 运行自动化测试套件
npm test
```

---

## 四、测试案例与多模型兼容性矩阵（持续推进中）

* 详细验收标准见 [ACCEPTANCE.md](./ACCEPTANCE.md)。
* **多厂商大模型横评矩阵**（将于 **M4** 使用同一版本工程与同一组 N1–N3 / E1–E3 样例实测后填入）：

| 模型厂商 | 模型名称与版本 | N1 | N2 | N3 | E1 | E2 | E3 | 运行日志 |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| 待 M4 实测 | — | — | — | — | — | — | — | — |

---

## 五、开发里程碑（Roadmap）

- [x] **M1**：立项申报与验收矩阵、跨宿主 `SKILL.md`、官方 `lceda-pro` CLI 双引擎封装、V3 `.eprj3` 全量解析器与实测测试
- [ ] **M2**：产线级 DFM & Design Review 引擎（含嘉立创公共 SMT 实时库存/基础库核验）+ 事务性原地自动修复闭环
- [ ] **M3**：窄域许愿式 PCB 生成器（电源/555与传感器/MCU 最小系统）与增量改版 ECO 引擎
- [ ] **M4**：多厂商大模型 Runner 与横评基准测试、3+ 标杆测试案例可复现运行日志
- [ ] **M5**：社区公开试用反馈迭代与演示视频发布
