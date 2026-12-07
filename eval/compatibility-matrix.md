# JLC-Forge 多厂商大模型兼容性实测矩阵

- **更新时间**: 2026-12-07T12:43:03.416Z
- **统一评测任务组（同一工程版本 + 同一 3 项确定性任务）**: `wish-intent` (许愿解析+编译+严格格式与DFM) / `revise-eco` (扩板+加宽+丝印+UUID保留) / `scope-and-triage` (超纲DDR5拒答 + E2冲突识别)
- **当前环境实测通过厂商数**: **2** / 11 已注册适配器
> 诚实声明：下表严格区分“本机实测跑通并留存原始日志”的厂商与“已提供统一 REST/CLI 适配器、需配置对应厂商 API Key 后一键复跑”的厂商；绝不伪造未配置密钥的实测结果。

| 厂商 | 标识 | 实测/默认模型 | 状态 | 通过任务 | 复现日志 | 复现命令 |
| :--- | :--- | :--- | :--- | :---: | :--- | :--- |
| OpenAI | `openai` | `gpt-6.2-astra` | ✅ 实测通过 (codex-cli) | 3/3 | `eval/logs/openai.json` | `node bin/jlc-forge.mjs eval --vendors openai` |
| Anthropic (Claude) | `anthropic` | `claude-opus-5-5` | ✅ 实测通过 (claude-cli) | 3/3 | `eval/logs/anthropic.json` | `node bin/jlc-forge.mjs eval --vendors anthropic` |
| DeepSeek | `deepseek` | deepseek-chat | ⏳ 已适配待测（配置 `DEEPSEEK_API_KEY` 后运行） | — | — | `node bin/jlc-forge.mjs eval --vendors deepseek` |
| Google (Gemini) | `google` | gemini-2.5-flash | ⏳ 已适配待测（配置 `GEMINI_API_KEY` 后运行） | — | — | `node bin/jlc-forge.mjs eval --vendors google` |
| 阿里云通义千问 (Qwen) | `qwen` | qwen-plus | ⏳ 已适配待测（配置 `DASHSCOPE_API_KEY` 后运行） | — | — | `node bin/jlc-forge.mjs eval --vendors qwen` |
| 智谱AI (GLM) | `zhipu` | glm-4-plus | ⏳ 已适配待测（配置 `ZHIPU_API_KEY` 后运行） | — | — | `node bin/jlc-forge.mjs eval --vendors zhipu` |
| 月之暗面 (Kimi) | `kimi` | moonshot-v1-8k | ⏳ 已适配待测（配置 `MOONSHOT_API_KEY` 后运行） | — | — | `node bin/jlc-forge.mjs eval --vendors kimi` |
| 字节跳动豆包 (Ark) | `doubao` | doubao-1-5-pro-32k | ⏳ 已适配待测（配置 `ARK_API_KEY` 后运行） | — | — | `node bin/jlc-forge.mjs eval --vendors doubao` |
| MiniMax | `minimax` | MiniMax-Text-01 | ⏳ 已适配待测（配置 `MINIMAX_API_KEY` 后运行） | — | — | `node bin/jlc-forge.mjs eval --vendors minimax` |
| 腾讯混元 (Hunyuan) | `hunyuan` | hunyuan-turbo | ⏳ 已适配待测（配置 `HUNYUAN_API_KEY` 后运行） | — | — | `node bin/jlc-forge.mjs eval --vendors hunyuan` |
| Ollama (Local Open-Weights) | `ollama` | qwen2.5:7b | ⏳ 已适配待测（配置 `OLLAMA_BASE_URL` 后运行） | — | — | `node bin/jlc-forge.mjs eval --vendors ollama` |
