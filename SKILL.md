---
name: jlc-forge
description: >-
  JLC-Forge (立创智板) AI Agent Skill for EasyEDA Pro (嘉立创EDA专业版 >= 4.1.70).
  Supports narrow-domain wish-driven PCB generation, constraint-preserving incremental revision,
  and production-grade DFM Design Review & transactional in-place auto-repair on .eprj3 projects.
---

# JLC-Forge Agent Skill

本 Skill 面向 **Claude Code、Codex、Trae、Qoder、Google Antigravity** 等主流 AI Agent 宿主，遵循嘉立创EDA专业版官方 CLI（`lceda-pro` / `easyeda-pro` `>= 4.1.70`）与 `.eprj3` V3 工程规范。

---

## 一、强制工程安全规则（必须严格遵守）

1. **短纯英文路径原则**：新建或临时处理的 `.eprj3` 工程目录必须使用短纯英文路径（无中文、无空格），防止 CLI 参数解析或客户端路径异常。
2. **禁止与 GUI 并发改写同一 `.eprj3`**：`.eprj3` 与打开的编辑器保持双向同步；执行离线读写/修复前，确保当前工程未在交互式窗口中被用户同时编辑，或在关闭/隔离副本确认无误后再由客户端重载。
3. **写盘即校验**：对 `.esch2` / `.epcb2` 做任何创建或原地修改后，**必须**执行 `node bin/jlc-forge.mjs validate <project-dir>`（底层调用 `lceda-pro format validate`），确保 `error === 0`。
4. **会话回收**：凡通过 `lceda-pro open --headless` 开启的后台会话，操作完成后必须调用 `session close --destroy` 清理，避免孤儿进程堆积。
5. **严禁自造虚构能力**：`lceda-pro` CLI 当前不提供 SPICE 电路仿真、PCB 电磁热仿真或 3D 光追导出，不要向用户虚构或调用不存在的命令。

---

## 二、可用工具命令

> 运行前确认 Node.js `>= 20.0.0` 与嘉立创EDA专业版 `>= 4.1.70` 已就绪。

```bash
# 1. 环境自检（探测 lceda-pro 可执行文件、版本号及 doctor 连通性）
node bin/jlc-forge.mjs doctor

# 2. 解析 .eprj3 工程（输出原理图网表连通性、PCB 器件/焊盘/走线/过孔/铺铜/禁区结构化报告）
node bin/jlc-forge.mjs inspect <project-dir> [--json]

# 3. 批量调用官方 lceda-pro format validate 校验全部原理图与 PCB 文件
node bin/jlc-forge.mjs validate <project-dir> [--lenient] [--json]
```

*(后续里程碑将按 `PROPOSAL.md` 解锁 `review`、`repair`、`wish`、`revise` 与多模型 `eval` 子命令。)*

---

## 三、标准 Agent 工作流

1. **环境探测**：先执行 `node bin/jlc-forge.mjs doctor` 确认 `lceda-pro` 版本及运行状态；若找不到客户端，提示用户设置 `LCEDA_PRO_BIN` 或安装最新嘉立创EDA专业版。
2. **工程体检（Inspect & Validate）**：对已有 `.eprj3` 先运行 `inspect --json` 获取原理图连通网表与 PCB 几何拓扑，再运行 `validate` 确认格式基线。
3. **产线级审查与修复闭环（M2 起）**：遵循“快照备份 → 规则/库存核验 → 安全项原地修复 → 危险冲突拦截汇报 → `format validate` + Headless DRC 复验”闭环，保留完整运行日志以供复现。
