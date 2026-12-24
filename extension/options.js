import { installCrashNet } from "./crash-net.js";
import { DEFAULT_SETTINGS, PRESETS, loadSettings, normalizeSettings, saveSettings, summarizeSettings } from "./settings.js";

const form = document.querySelector("#settings-form");
const presetEl = document.querySelector("#preset");
const presetHint = document.querySelector("#preset-hint");
const apiFields = document.querySelector("#api-fields");
const backendField = document.querySelector("#backend-field");
const backendEl = document.querySelector("#backend");
const baseUrlEl = document.querySelector("#base_url");
const apiKeyEl = document.querySelector("#api_key");
const toggleKey = document.querySelector("#toggle-key");
const modelEl = document.querySelector("#model");
const modelLabel = document.querySelector("#model-label");
const reasoningField = document.querySelector("#reasoning-field");
const reasoningEl = document.querySelector("#reasoning_effort");
const concurrencyEl = document.querySelector("#concurrency");
const levelEl = document.querySelector("#level");
const accentEl = document.querySelector("#accent");
const densityEl = document.querySelector("#density");
const paperEl = document.querySelector("#paper");
const answerEl = document.querySelector("#answer_placement");
const showTranslationEl = document.querySelector("#show_translation");
const showEnDefEl = document.querySelector("#show_en_definition");
const exportAnkiEl = document.querySelector("#export_anki");
const exportMdEl = document.querySelector("#export_markdown");
const exportTexEl = document.querySelector("#export_tex");
const testBtn = document.querySelector("#test-conn");
const testStatus = document.querySelector("#test-status");
const saveStatus = document.querySelector("#save-status");
const resetBtn = document.querySelector("#reset");

installCrashNet("options", () => summarizeSettings({ preset: presetEl?.value, model: modelEl?.value }));

for (const [key, info] of Object.entries(PRESETS)) {
  const option = document.createElement("option");
  option.value = key;
  option.textContent = info.label;
  presetEl.append(option);
}

function setStatus(node, text, state = "") {
  node.textContent = text;
  if (state) node.dataset.state = state;
  else delete node.dataset.state;
}

function syncPresetUi({ applyDefaults = false } = {}) {
  const key = presetEl.value;
  const info = PRESETS[key] || PRESETS.custom;
  const isCodex = key === "codex";
  presetHint.textContent = info.hint;
  apiFields.hidden = isCodex;
  backendField.hidden = key !== "custom";
  reasoningField.hidden = !isCodex;
  modelLabel.textContent = isCodex ? "模型名称（可选，留空用默认）" : "模型名称";
  apiKeyEl.placeholder = info.requiresKey ? "必填，仅存于本机" : "可留空（如本机 Ollama）";
  if (applyDefaults) {
    backendEl.value = info.backend;
    baseUrlEl.value = info.baseUrl;
    modelEl.value = info.model;
    concurrencyEl.value = isCodex ? "2" : "3";
  }
}

function populate(settings) {
  const s = normalizeSettings(settings);
  presetEl.value = s.preset;
  backendEl.value = s.backend;
  baseUrlEl.value = s.base_url;
  apiKeyEl.value = s.api_key;
  modelEl.value = s.model;
  reasoningEl.value = s.reasoning_effort;
  concurrencyEl.value = String(s.concurrency);
  levelEl.value = s.level;
  accentEl.value = s.accent;
  densityEl.value = s.density;
  paperEl.value = s.paper;
  answerEl.value = s.answer_placement;
  showTranslationEl.checked = s.show_translation;
  showEnDefEl.checked = s.show_en_definition;
  exportAnkiEl.checked = s.export_anki;
  exportMdEl.checked = s.export_markdown;
  exportTexEl.checked = s.export_tex;
  syncPresetUi();
}

function readForm() {
  return normalizeSettings({
    preset: presetEl.value,
    backend: presetEl.value === "custom" ? backendEl.value : PRESETS[presetEl.value].backend,
    base_url: baseUrlEl.value,
    api_key: apiKeyEl.value,
    model: modelEl.value,
    reasoning_effort: reasoningEl.value,
    concurrency: Number(concurrencyEl.value),
    level: levelEl.value,
    accent: accentEl.value,
    density: densityEl.value,
    paper: paperEl.value,
    answer_placement: answerEl.value,
    show_translation: showTranslationEl.checked,
    show_en_definition: showEnDefEl.checked,
    export_anki: exportAnkiEl.checked,
    export_markdown: exportMdEl.checked,
    export_tex: exportTexEl.checked,
  });
}

presetEl.addEventListener("change", () => {
  syncPresetUi({ applyDefaults: true });
  setStatus(testStatus, "");
});

toggleKey.addEventListener("click", () => {
  const hidden = apiKeyEl.type === "password";
  apiKeyEl.type = hidden ? "text" : "password";
  toggleKey.textContent = hidden ? "隐藏" : "显示";
});

testBtn.addEventListener("click", async () => {
  const draft = readForm();
  testBtn.disabled = true;
  setStatus(testStatus, "正在测试连接…");
  try {
    const result = await chrome.runtime.sendMessage({ type: "check", settings: draft });
    setStatus(testStatus, result?.message || "没有收到本机助手响应。", result?.ok ? "ok" : "error");
  } catch {
    setStatus(testStatus, "无法联系扩展后台，请重新加载扩展后重试。", "error");
  } finally {
    testBtn.disabled = false;
  }
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const saved = await saveSettings(readForm());
    populate(saved);
    setStatus(saveStatus, "已保存。新加入或即将开始的任务将使用此配置。", "ok");
  } catch {
    setStatus(saveStatus, "保存失败，请重试。", "error");
  }
});

resetBtn.addEventListener("click", async () => {
  const saved = await saveSettings(DEFAULT_SETTINGS);
  populate(saved);
  setStatus(saveStatus, "已恢复默认设置。", "ok");
  setStatus(testStatus, "");
});

populate(await loadSettings());
