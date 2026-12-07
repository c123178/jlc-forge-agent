---
name: jlc-forge
version: 1.0.0
description: >-
  JLC-Forge (立创智板) AI Agent Skill for EasyEDA Pro (嘉立创EDA专业版 >= 4.1.70).
  Supports narrow-domain wish-driven PCB generation, constraint-preserving incremental revision,
  and production-grade DFM Design Review & transactional in-place auto-repair on any .eprj3 project.
---

# JLC-Forge Agent Skill (v1.0.0)

本 Skill 面向 **Claude Code、Codex、Trae、Qoder、Google Antigravity** 等主流 AI Agent 宿主，遵循嘉立创EDA专业版官方 CLI（`lceda-pro` / `easyeda-pro` `>= 4.1.70`）与 `.eprj3` V3 工程规范。

---

## 一、核心能力契约（输入 → EDA 操作 → 输出 → 验收方法）

| 能力 | 明确输入 | 底层 EDA 操作 | 确定性输出 | 验收方法 |
| :--- | :--- | :--- | :--- | :--- |
| **`wish` 窄域许愿式 PCB 生成** | 自然语言/JSON 需求（`typec-ldo-power` / `ne555-astable` / `i2c-sensor-hub` / `mcu-min-system`） | 从本机嘉立创系统库提取的真实 3.0 Symbol/Footprint/Device 源码组装 `.esch2` + 45° 双层 A* 走线 + 晶振 `NO_POURS` + 双面 `GND` 铺铜 | 完整 `.eprj3` 工程目录 + `forge-summary.json` | 严格 `lceda-pro format validate` `0 Error` + 13 规则 `review` `0 Error` |
| **`revise` 约束保留增量改版** | 已有 `.eprj3` + ECO 指令（扩板框 / 电源加宽 / 基础库替换 / 丝印版本） | 先校验缩板与线距安全，再以快照事务追加高 `ticket` V3 记录，保留原 UUID 与未改器件坐标 | 原地更新的 `.eprj3` + `eco-report.json` / `.md` | UUID 与未受影响器件坐标 `100%` 一致 + 严格 `format validate` `0 Error` |
| **`review` 通用产线级 DFM 审计** | **任意** `.eprj3` 工程目录（与具体板型无关） | 静态解析原理图网表连通与 PCB 几何 + `format validate` + 可选 Headless `eda.pcb_Drc.checkDetailed` + 嘉立创公共 SMT API | 结构化 JSON 与中文 Markdown 审计报告 | 精准输出每项违规坐标、位号、安全可修标记（`autoFixable`） |
| **`repair` 事务性原地自动修复** | **任意**含产线缺陷的 `.eprj3` 工程 | 快照至 `D:\CodexData\tmp\jlc-forge-snapshots` → 自动倒角/微段合并/统一线宽/电源加宽/晶振禁铺铜/位号与孤立网络拼写 → 严格校验 | 修复后工程 + Before/After 量化对照（失败自动回滚） | 复检清零可修复项；物理碰撞（`PCB-005`）与断线（`SCH-001`）拒绝盲修 |
| **`eval` 跨厂商多模型横向验证** | 注册厂商列表（10 家比赛厂商 + Ollama / CLI） | 同一工程版本 + 同一 3 项确定性任务（`wish-intent` / `revise-eco` / `scope-and-triage`） | `eval/logs/<vendor>.json` + `eval/compatibility-matrix.md` | 模型输出直接驱动 `compileWish` / `reviseProject` 并过严格校验 |

---

## 二、适用范围与异常拦截边界（绝不越界臆造）

* **明确支持**：2 层板窄域生成（`typec-ldo-power`、`ne555-astable`、`i2c-sensor-hub`、`mcu-min-system`）、基于真实系统库立创料号的约束保留改版、**任意 `.eprj3` 工程**的 13 规则 DFM/Review 与安全事务自修复。
* **明确拒绝 / 安全降级**：
  * **超纲需求**（如 DDR3/4/5、PCIe、BGA、24/77GHz 射频雷达、4 层以上主板、SPICE/电磁热仿真、3D 光追）：`resolveWishToSpec` 立即返回 `UNSUPPORTED_DOMAIN`，绝不输出无效工程。
  * **高风险不可盲修项**：同面实体碰撞（`PCB-005`）、不同网络短路/安全间距违例（`PCB-006`）、阻容感表层下穿线（`PCB-004`）、原理图悬空引脚（`SCH-001`）→ `repair` 只精确报告坐标与位号并拒绝盲改；`revise` 拒绝会裁切器件的缩板（`UNSAFE_RESIZE`）或导致间距 `< 6 mil` 的过宽走线（`UNSAFE_WIDEN_NET`）。
  * **占位料号 / 离线客户端**：`C99000xxxx` 触发 `BOM-001`；无客户端或客户端处于 `ONLINE` 全在线模式时优雅跳过本地 Headless 打开并保持确定性 `PCB-006` 铜皮核验。

---

## 三、强制工程安全规则（必须严格遵守）

1. **短纯英文路径原则**：新建或临时处理的 `.eprj3` 工程目录必须使用短纯英文路径（无中文、无空格）。
2. **禁止与 GUI 并发改写同一 `.eprj3`**：执行离线读写/修复前确保当前工程未在交互式窗口中同时编辑。
3. **写盘即严格校验**：任何创建或修改后，**必须**执行 `node bin/jlc-forge.mjs validate <project-dir>`（不加 `--lenient`）验证 `error === 0`。
4. **绝不篡改用户客户端模式**：若客户端处于 `ONLINE` 模式，绝不强制调用 `mode switch`，使用隔离无头会话读取系统库且结束后必须 `session close --destroy`。
5. **严禁自造虚构封装/符号**：全部新建与替代元件严格来自 `src/library/official-cache/parts.json`（经由本机官方 `getDocumentSource` 提取）或真实联网拉取结果。

---

## 四、完整 CLI 命令速查

```bash
# 1. 环境自检（探测 lceda-pro 版本与 doctor 连通性）
node bin/jlc-forge.mjs doctor --pretty

# 2. 解析任意 .eprj3 工程并校验严格格式
node bin/jlc-forge.mjs inspect <eprj3-dir>
node bin/jlc-forge.mjs validate <eprj3-dir>

# 3. 通用产线级 Design Review（支持实时嘉立创 SMT 库存核验）
node bin/jlc-forge.mjs review <eprj3-dir> [--online-bom] [--out review.md]

# 4. 事务性原地自动修复 + 修复前后量化对比报告
node bin/jlc-forge.mjs repair <eprj3-dir> [--online-bom] [--out repair-report.md]

# 5. 一句话窄域许愿生成完整可打样工程
node bin/jlc-forge.mjs wish "做一个40x25mm的Type-C 5V转3.3V电源模块" --out D:\CodexData\tmp\my-power

# 6. 约束保留增量改版（扩板框 / 加宽电源线 / 更新版本号）
node bin/jlc-forge.mjs revise D:\CodexData\tmp\my-power --prompt "将板框扩板至48x30mm，5V电源线加宽至26mil，版本REV 1.1"

# 7. 查看 / 增补已认证立创 3.0 系统库零件缓存
node bin/jlc-forge.mjs library list

# 8. 一键运行 6 组独立验收案例（N1-N3 + E1-E3）
node examples/run-all-cases.mjs

# 9. 运行多厂商大模型 3 项统一基准评测
node bin/jlc-forge.mjs eval --vendors auto
```
