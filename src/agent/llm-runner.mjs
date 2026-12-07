import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

/**
 * Registry of the 10 contest-registered global model vendors + local Ollama & CLI runtimes.
 * Never logs or persists API key values.
 */
export const VENDOR_REGISTRY = {
  openai: {
    id: 'openai',
    displayName: 'OpenAI',
    protocol: 'openai-compatible',
    envKey: 'OPENAI_API_KEY',
    baseUrlEnv: 'OPENAI_BASE_URL',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    cliFallback: 'codex-cli',
  },
  anthropic: {
    id: 'anthropic',
    displayName: 'Anthropic (Claude)',
    protocol: 'anthropic',
    envKey: 'ANTHROPIC_API_KEY',
    baseUrlEnv: 'ANTHROPIC_BASE_URL',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-sonnet-4-20250514',
    cliFallback: 'claude-cli',
  },
  deepseek: {
    id: 'deepseek',
    displayName: 'DeepSeek',
    protocol: 'openai-compatible',
    envKey: 'DEEPSEEK_API_KEY',
    baseUrlEnv: 'DEEPSEEK_BASE_URL',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
  },
  google: {
    id: 'google',
    displayName: 'Google (Gemini)',
    protocol: 'gemini',
    envKey: 'GEMINI_API_KEY',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-2.5-flash',
  },
  qwen: {
    id: 'qwen',
    displayName: '阿里云通义千问 (Qwen)',
    protocol: 'openai-compatible',
    envKey: 'DASHSCOPE_API_KEY',
    baseUrlEnv: 'DASHSCOPE_BASE_URL',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
  },
  zhipu: {
    id: 'zhipu',
    displayName: '智谱AI (GLM)',
    protocol: 'openai-compatible',
    envKey: 'ZHIPU_API_KEY',
    baseUrlEnv: 'ZHIPU_BASE_URL',
    defaultBaseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4-plus',
  },
  kimi: {
    id: 'kimi',
    displayName: '月之暗面 (Kimi)',
    protocol: 'openai-compatible',
    envKey: 'MOONSHOT_API_KEY',
    baseUrlEnv: 'MOONSHOT_BASE_URL',
    defaultBaseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'moonshot-v1-8k',
  },
  doubao: {
    id: 'doubao',
    displayName: '字节跳动豆包 (Ark)',
    protocol: 'openai-compatible',
    envKey: 'ARK_API_KEY',
    baseUrlEnv: 'ARK_BASE_URL',
    defaultBaseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    defaultModel: 'doubao-1-5-pro-32k',
  },
  minimax: {
    id: 'minimax',
    displayName: 'MiniMax',
    protocol: 'openai-compatible',
    envKey: 'MINIMAX_API_KEY',
    baseUrlEnv: 'MINIMAX_BASE_URL',
    defaultBaseUrl: 'https://api.minimax.chat/v1',
    defaultModel: 'MiniMax-Text-01',
  },
  hunyuan: {
    id: 'hunyuan',
    displayName: '腾讯混元 (Hunyuan)',
    protocol: 'openai-compatible',
    envKey: 'HUNYUAN_API_KEY',
    baseUrlEnv: 'HUNYUAN_BASE_URL',
    defaultBaseUrl: 'https://api.hunyuan.cloud.tencent.com/v1',
    defaultModel: 'hunyuan-turbo',
  },
  ollama: {
    id: 'ollama',
    displayName: 'Ollama (Local Open-Weights)',
    protocol: 'openai-compatible',
    envKey: null,
    baseUrlEnv: 'OLLAMA_BASE_URL',
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
    defaultModel: 'qwen2.5:7b',
  },
};

export function hasLocalCli(name) {
  const cmd = process.platform === 'win32' ? 'where.exe' : 'which';
  const r = spawnSync(cmd, [name], { encoding: 'utf8', windowsHide: true, timeout: 4000 });
  return r.status === 0 && Boolean((r.stdout || '').trim());
}

/**
 * Inspect configured credentials / local CLIs safely without ever reading or printing key contents.
 */
export function detectAvailableVendors() {
  const hasCodex = hasLocalCli('codex');
  const hasClaude = hasLocalCli('claude');
  const out = [];
  for (const v of Object.values(VENDOR_REGISTRY)) {
    const hasKey = v.envKey ? Boolean(process.env[v.envKey]) : false;
    const hasCli =
      (v.cliFallback === 'codex-cli' && hasCodex)
      || (v.cliFallback === 'claude-cli' && hasClaude);
    out.push({
      id: v.id,
      displayName: v.displayName,
      protocol: v.protocol,
      envKey: v.envKey,
      hasApiKey: hasKey,
      cliFallback: v.cliFallback || null,
      hasCliFallback: hasCli,
      runnable: hasKey || hasCli,
      defaultModel: v.defaultModel,
    });
  }
  return out;
}

export function extractJsonObject(rawText) {
  const txt = String(rawText || '').trim();
  const fenced = txt.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const candidate = fenced ? fenced[1].trim() : txt;
  try {
    return JSON.parse(candidate);
  } catch {
    const first = candidate.indexOf('{');
    const last = candidate.lastIndexOf('}');
    if (first >= 0 && last > first) {
      return JSON.parse(candidate.slice(first, last + 1));
    }
    throw new Error(`Failed to parse JSON object from model output: ${txt.slice(0, 160)}`);
  }
}

function readConfiguredCodexModel() {
  try {
    const home = process.env.USERPROFILE || process.env.HOME;
    if (!home) return null;
    const cfgPath = `${home}/.codex/config.toml`;
    if (!fs.existsSync(cfgPath)) return null;
    const raw = fs.readFileSync(cfgPath, 'utf8');
    const m = raw.match(/^\s*model\s*=\s*["']([^"']+)["']/m);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

function runCliClean(binName, args, opts) {
  if (process.platform === 'win32') {
    const res = spawnSync(binName, args, { ...opts, shell: false });
    if (!res.error || res.error.code !== 'ENOENT') return res;
    // Windows .cmd wrappers (`npm` global shims like `codex.cmd`) require ComSpec without shell:true args concat warning
    const quoteArg = (a) => (/[\s"&|<>^]/.test(a) ? `"${String(a).replace(/"/g, '\\"')}"` : String(a));
    const cmdLine = `${binName} ${args.map(quoteArg).join(' ')}`;
    return spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', cmdLine], { ...opts, shell: false });
  }
  return spawnSync(binName, args, { ...opts, shell: false });
}

function invokeCodexCli({ systemPrompt, userPrompt, model, timeoutMs }) {
  const combined = `${systemPrompt}\n\n${userPrompt}\n`;
  const args = ['exec', '--ephemeral', '--skip-git-repo-check', '--sandbox', 'read-only', '--json'];
  if (model) args.push('-m', model);
  args.push('-');

  const workDir = fs.existsSync('D:\\CodexData\\tmp') ? 'D:\\CodexData\\tmp' : process.cwd();
  const start = Date.now();
  const res = runCliClean('codex', args, {
    input: combined,
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
    cwd: workDir,
  });
  const durationMs = Date.now() - start;

  if (res.error) {
    return { ok: false, durationMs, command: `codex ${args.join(' ')}`, error: res.error.message };
  }

  let actualModel = model || readConfiguredCodexModel() || 'codex-cli-0.170.0';
  let text = '';
  for (const line of String(res.stdout || '').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const evt = JSON.parse(trimmed);
      if (evt.model) actualModel = evt.model;
      if (evt.type === 'item.completed' && evt.item?.type === 'agent_message' && evt.item.text) {
        text = evt.item.text;
      } else if (evt.type === 'response.output_text.done' && evt.text) {
        text = evt.text;
      }
    } catch {
      // ignore non-json lines
    }
  }

  if (res.status !== 0 || !text) {
    return {
      ok: false,
      durationMs,
      command: `codex ${args.join(' ')}`,
      actualModel,
      error: `exit=${res.status}: ${(res.stderr || res.stdout || '').slice(0, 300)}`,
    };
  }
  return { ok: true, durationMs, command: `codex ${args.join(' ')}`, actualModel, text };
}

function invokeClaudeCli({ systemPrompt, userPrompt, model, timeoutMs }) {
  const combined = `${systemPrompt}\n\n${userPrompt}\n`;
  const args = ['-p', '--no-session-persistence', '--output-format', 'json'];
  if (model) args.push('--model', model);

  const workDir = fs.existsSync('D:\\CodexData\\tmp') ? 'D:\\CodexData\\tmp' : process.cwd();
  const start = Date.now();
  const res = runCliClean('claude', args, {
    input: combined,
    encoding: 'utf8',
    timeout: timeoutMs,
    windowsHide: true,
    cwd: workDir,
  });
  const durationMs = Date.now() - start;

  if (res.error) {
    return { ok: false, durationMs, command: `claude ${args.join(' ')}`, error: res.error.message };
  }

  try {
    const parsed = JSON.parse(String(res.stdout || '').trim());
    const modelsUsed = Object.keys(parsed.modelUsage || {});
    const actualModel = modelsUsed[0] || model || 'claude-code-default';
    if (res.status !== 0 || parsed.is_error || !parsed.result) {
      return {
        ok: false,
        durationMs,
        command: `claude ${args.join(' ')}`,
        actualModel,
        error: parsed.result || parsed.error || `exit=${res.status}`,
      };
    }
    return {
      ok: true,
      durationMs,
      command: `claude ${args.join(' ')}`,
      actualModel,
      text: parsed.result,
      rawUsage: parsed.usage || null,
    };
  } catch {
    return {
      ok: false,
      durationMs,
      command: `claude ${args.join(' ')}`,
      error: `exit=${res.status}: ${(res.stderr || res.stdout || '').slice(0, 300)}`,
    };
  }
}

async function invokeOpenAiCompatible(vendor, { systemPrompt, userPrompt, model, timeoutMs }) {
  const apiKey = vendor.envKey ? process.env[vendor.envKey] : 'ollama';
  const baseUrl = (vendor.baseUrlEnv && process.env[vendor.baseUrlEnv]) || vendor.defaultBaseUrl;
  const endpoint = `${baseUrl.replace(/\/$/, '')}/chat/completions`;
  const useModel = model || vendor.defaultModel;
  const start = Date.now();

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    },
    body: JSON.stringify({
      model: useModel,
      temperature: 0,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  const durationMs = Date.now() - start;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    return {
      ok: false,
      durationMs,
      command: `POST ${endpoint} (model=${useModel})`,
      error: `HTTP ${res.status}: ${JSON.stringify(body).slice(0, 260)}`,
    };
  }
  const text = body?.choices?.[0]?.message?.content || '';
  return {
    ok: Boolean(text),
    durationMs,
    command: `POST ${endpoint} (model=${useModel})`,
    actualModel: body?.model || useModel,
    text,
    rawUsage: body?.usage || null,
  };
}

async function invokeAnthropicRest(vendor, { systemPrompt, userPrompt, model, timeoutMs }) {
  const apiKey = process.env[vendor.envKey];
  const baseUrl = (vendor.baseUrlEnv && process.env[vendor.baseUrlEnv]) || vendor.defaultBaseUrl;
  const endpoint = `${baseUrl.replace(/\/$/, '')}/messages`;
  const useModel = model || vendor.defaultModel;
  const start = Date.now();

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: useModel,
      max_tokens: 512,
      temperature: 0,
      system: systemPrompt,
      messages: [{ role: 'user', content: userPrompt }],
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  const durationMs = Date.now() - start;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    return {
      ok: false,
      durationMs,
      command: `POST ${endpoint} (model=${useModel})`,
      error: `HTTP ${res.status}: ${JSON.stringify(body).slice(0, 260)}`,
    };
  }
  const text = body?.content?.map((c) => c.text || '').join('\n') || '';
  return {
    ok: Boolean(text),
    durationMs,
    command: `POST ${endpoint} (model=${useModel})`,
    actualModel: body?.model || useModel,
    text,
    rawUsage: body?.usage || null,
  };
}

async function invokeGeminiRest(vendor, { systemPrompt, userPrompt, model, timeoutMs }) {
  const apiKey = process.env[vendor.envKey];
  const useModel = model || vendor.defaultModel;
  const endpoint = `${vendor.defaultBaseUrl}/models/${useModel}:generateContent`;
  const start = Date.now();

  const res = await fetch(`${endpoint}?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
      generationConfig: { temperature: 0 },
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });

  const durationMs = Date.now() - start;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    return {
      ok: false,
      durationMs,
      command: `POST ${endpoint}`,
      error: `HTTP ${res.status}: ${JSON.stringify(body).slice(0, 260)}`,
    };
  }
  const text = body?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('\n') || '';
  return {
    ok: Boolean(text),
    durationMs,
    command: `POST ${endpoint}`,
    actualModel: body?.modelVersion || useModel,
    text,
    rawUsage: body?.usageMetadata || null,
  };
}

/**
 * Invoke a configured vendor adapter (API Key REST first, or explicit/available local CLI fallback).
 * @param {string} vendorId
 * @param {{ systemPrompt: string, userPrompt: string, model?: string, preferCli?: boolean, timeoutMs?: number }} params
 */
export async function invokeVendor(vendorId, params) {
  const vendor = VENDOR_REGISTRY[vendorId];
  if (!vendor) {
    throw new Error(`Unknown vendor "${vendorId}". Registered: ${Object.keys(VENDOR_REGISTRY).join(', ')}`);
  }
  const timeoutMs = params.timeoutMs || 60000;
  const hasKey = vendor.envKey ? Boolean(process.env[vendor.envKey]) : false;

  const tryCli = () => {
    if (vendor.cliFallback === 'codex-cli' && hasLocalCli('codex')) {
      return { adapterType: 'codex-cli', ...invokeCodexCli({ ...params, timeoutMs }) };
    }
    if (vendor.cliFallback === 'claude-cli' && hasLocalCli('claude')) {
      return { adapterType: 'claude-cli', ...invokeClaudeCli({ ...params, timeoutMs }) };
    }
    return null;
  };

  if (params.preferCli) {
    const cliRes = tryCli();
    if (cliRes) return { vendor: vendor.id, vendorDisplayName: vendor.displayName, ...cliRes };
  }

  if (hasKey || vendor.id === 'ollama') {
    try {
      let restRes;
      if (vendor.protocol === 'anthropic') {
        restRes = await invokeAnthropicRest(vendor, { ...params, timeoutMs });
      } else if (vendor.protocol === 'gemini') {
        restRes = await invokeGeminiRest(vendor, { ...params, timeoutMs });
      } else {
        restRes = await invokeOpenAiCompatible(vendor, { ...params, timeoutMs });
      }
      if (restRes.ok) {
        return { vendor: vendor.id, vendorDisplayName: vendor.displayName, adapterType: `${vendor.protocol}-rest`, ...restRes };
      }
      // Fall back cleanly to local CLI if REST failed (e.g. region/proxy/billing) and CLI is available
      const cliRes = tryCli();
      if (cliRes && cliRes.ok) {
        return {
          vendor: vendor.id,
          vendorDisplayName: vendor.displayName,
          restError: restRes.error,
          ...cliRes,
        };
      }
      return { vendor: vendor.id, vendorDisplayName: vendor.displayName, adapterType: `${vendor.protocol}-rest`, ...restRes };
    } catch (err) {
      const cliRes = tryCli();
      if (cliRes && cliRes.ok) {
        return {
          vendor: vendor.id,
          vendorDisplayName: vendor.displayName,
          restError: err.message,
          ...cliRes,
        };
      }
      return { vendor: vendor.id, vendorDisplayName: vendor.displayName, adapterType: `${vendor.protocol}-rest`, ok: false, error: err.message };
    }
  }

  const cliRes = tryCli();
  if (cliRes) {
    return { vendor: vendor.id, vendorDisplayName: vendor.displayName, ...cliRes };
  }

  return {
    vendor: vendor.id,
    vendorDisplayName: vendor.displayName,
    adapterType: 'unconfigured',
    ok: false,
    skipped: true,
    error: `未配置环境变量 ${vendor.envKey}${vendor.cliFallback ? ` 且未检测到 ${vendor.cliFallback}` : ''}`,
  };
}
