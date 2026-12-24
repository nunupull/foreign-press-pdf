export const SETTINGS_KEY = "readingPdfSettings";

export const PRESETS = {
  codex: {
    label: "Codex CLI（ChatGPT 账号）",
    shortLabel: "Codex",
    backend: "codex",
    baseUrl: "",
    model: "",
    requiresKey: false,
    hint: "使用本机已登录的 ChatGPT 桌面应用或 Codex CLI，无需 API Key。",
  },
  deepseek: {
    label: "DeepSeek",
    shortLabel: "DeepSeek",
    backend: "openai",
    baseUrl: "https://api.deepseek.com/v1",
    model: "deepseek-chat",
    requiresKey: true,
    hint: "OpenAI 兼容接口，支持服务端前缀缓存，性价比高。",
  },
  openai: {
    label: "OpenAI",
    shortLabel: "OpenAI",
    backend: "openai",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-4.1-mini",
    requiresKey: true,
    hint: "OpenAI 官方接口，支持严格 JSON Schema 输出。",
  },
  gemini: {
    label: "Google Gemini",
    shortLabel: "Gemini",
    backend: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    model: "gemini-2.5-flash",
    requiresKey: true,
    hint: "Gemini 原生接口，支持原生结构化 JSON Schema。",
  },
  anthropic: {
    label: "Anthropic Claude",
    shortLabel: "Claude",
    backend: "anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    model: "claude-sonnet-4-5",
    requiresKey: true,
    hint: "Anthropic Messages 接口，启用系统提示缓存与工具约束输出。",
  },
  openrouter: {
    label: "OpenRouter",
    shortLabel: "OpenRouter",
    backend: "openai",
    baseUrl: "https://openrouter.ai/api/v1",
    model: "openai/gpt-4.1-mini",
    requiresKey: true,
    hint: "聚合多家模型的 OpenAI 兼容接口。",
  },
  siliconflow: {
    label: "硅基流动 SiliconFlow",
    shortLabel: "SiliconFlow",
    backend: "openai",
    baseUrl: "https://api.siliconflow.cn/v1",
    model: "deepseek-ai/DeepSeek-V3",
    requiresKey: true,
    hint: "OpenAI 兼容接口，可填 DeepSeek / Qwen 等模型 ID。",
  },
  ollama: {
    label: "Ollama（本机模型）",
    shortLabel: "Ollama",
    backend: "openai",
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "qwen3:8b",
    requiresKey: false,
    hint: "通过本机助手直连 Ollama，无需 API Key，也无需配置浏览器 CORS。",
  },
  custom: {
    label: "自定义 OpenAI 兼容",
    shortLabel: "自定义",
    backend: "openai",
    baseUrl: "",
    model: "",
    requiresKey: false,
    hint: "适用于 LiteLLM、vLLM、One API 或任意 OpenAI 兼容接口。",
  },
};

export const LEVEL_LABELS = {
  cet4: "四级起步",
  cet6: "六级 / 考研",
  ielts: "雅思 / 托福",
  gre: "GRE / 高阶",
};

export const DENSITY_LABELS = {
  annotate: "手写批注",
  standard: "舒适阅读",
  compact: "省纸紧凑",
};

export const DEFAULT_SETTINGS = Object.freeze({
  preset: "codex",
  backend: "codex",
  base_url: "",
  api_key: "",
  model: "",
  reasoning_effort: "",
  level: "ielts",
  accent: "us",
  density: "annotate",
  paper: "a4",
  show_translation: true,
  show_en_definition: true,
  answer_placement: "end",
  export_anki: false,
  export_markdown: false,
  export_tex: false,
  concurrency: 2,
});

export function normalizeSettings(raw = {}) {
  const input = raw && typeof raw === "object" ? raw : {};
  const presetKey = Object.hasOwn(PRESETS, input.preset) ? input.preset : DEFAULT_SETTINGS.preset;
  const preset = PRESETS[presetKey];
  const backend = presetKey === "custom" && ["openai", "gemini", "anthropic"].includes(input.backend)
    ? input.backend
    : preset.backend;
  const str = (v, max = 512) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const pick = (v, list, fallback) => (list.includes(v) ? v : fallback);
  const bool = (v, fallback) => (typeof v === "boolean" ? v : fallback);
  const concurrency = Number.isInteger(input.concurrency) && input.concurrency >= 1 && input.concurrency <= 4
    ? input.concurrency
    : (backend === "codex" ? 2 : 3);
  return {
    preset: presetKey,
    backend,
    base_url: backend === "codex" ? "" : (str(input.base_url, 512) || preset.baseUrl),
    api_key: backend === "codex" ? "" : str(input.api_key, 512),
    model: str(input.model, 160) || (backend === "codex" ? "" : preset.model),
    reasoning_effort: backend === "codex" ? pick(input.reasoning_effort, ["", "low", "medium", "high"], "") : "",
    level: pick(input.level, ["cet4", "cet6", "ielts", "gre"], "ielts"),
    accent: pick(input.accent, ["us", "uk"], "us"),
    density: pick(input.density, ["annotate", "standard", "compact"], "annotate"),
    paper: pick(input.paper, ["a4", "b5", "tablet"], "a4"),
    show_translation: bool(input.show_translation, true),
    show_en_definition: bool(input.show_en_definition, true),
    answer_placement: pick(input.answer_placement, ["end", "inline", "hidden"], "end"),
    export_anki: bool(input.export_anki, false),
    export_markdown: bool(input.export_markdown, false),
    export_tex: bool(input.export_tex, false),
    concurrency,
  };
}

export function summarizeSettings(settings) {
  const s = normalizeSettings(settings);
  const preset = PRESETS[s.preset] || PRESETS.custom;
  const provider = s.backend === "codex"
    ? (s.model ? `Codex · ${s.model}` : "Codex CLI")
    : [preset.shortLabel, s.model].filter(Boolean).join(" · ");
  const parts = [provider, LEVEL_LABELS[s.level], DENSITY_LABELS[s.density]];
  if (s.paper !== "a4") parts.push(s.paper === "b5" ? "B5" : "平板");
  return parts.join(" · ");
}

export async function loadSettings() {
  const stored = (await chrome.storage.local.get(SETTINGS_KEY))[SETTINGS_KEY];
  return normalizeSettings(stored);
}

export async function saveSettings(raw) {
  const normalized = normalizeSettings(raw);
  await chrome.storage.local.set({ [SETTINGS_KEY]: normalized });
  return normalized;
}

const SECRET_RE_LIST = [
  /(bearer\s+|x-api-key[:=\s]+|x-goog-api-key[:=\s]+|[?&]key=)[A-Za-z0-9._~+/=-]{8,}/gi,
  /\b(?:sk-proj-|sk-svcacct-|sk-ant-|sk-)[A-Za-z0-9_-]{16,}\b/g,
  /\bgsk_[A-Za-z0-9]{20,}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\b(?:ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bhf_[A-Za-z0-9]{20,}\b/g,
];
const WIN_HOME_RE = /[A-Za-z]:[\\/]Users[\\/](?!Public\b|Default\b|All Users\b|runneradmin\b)[A-Za-z0-9._-]+/gi;
const POSIX_HOME_RE = /\/(?:Users|home)\/(?!Shared\b|runner\b)[A-Za-z0-9._-]+/g;

export function redactText(input, customSecret = "") {
  if (!input) return "";
  let value = String(input);
  if (customSecret && customSecret.length >= 6) {
    value = value.replaceAll(customSecret, "[REDACTED]");
  }
  value = value.replace(SECRET_RE_LIST[0], "$1[REDACTED]");
  for (let i = 1; i < SECRET_RE_LIST.length; i++) {
    value = value.replace(SECRET_RE_LIST[i], "[REDACTED]");
  }
  value = value.replace(WIN_HOME_RE, "%USERPROFILE%");
  value = value.replace(POSIX_HOME_RE, "~");
  return value;
}
