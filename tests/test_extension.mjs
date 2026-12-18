import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { DEFAULT_SETTINGS, PRESETS, normalizeSettings, summarizeSettings } from "../extension/settings.js";

// Minimal Chrome API stub so background.js helpers can be imported and tested directly in Node.
globalThis.chrome = {
  runtime: {
    id: "test-extension-id",
    getURL: (path = "") => "chrome-extension://test-extension-id/" + path,
    onStartup: { addListener() {} },
    onInstalled: { addListener() {} },
    onMessage: { addListener() {} },
  },
  downloads: {
    onDeterminingFilename: { addListener() {} },
    onChanged: { addListener() {} },
  },
  storage: {
    local: {
      async get() { return {}; },
      async set() {},
      async remove() {},
      async setAccessLevel() {},
    },
  },
  action: {
    async setBadgeText() {},
    async setBadgeBackgroundColor() {},
  },
};

const { parsePastedText } = await import("../extension/background.js");

test("manifest.json is valid and preserves extension key", () => {
  const manifest = JSON.parse(readFileSync(resolve("extension/manifest.json"), "utf8"));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, "2.3.0");
  assert.ok(manifest.key.startsWith("MIIBIjAN"));
  assert.ok(manifest.permissions.includes("unlimitedStorage"));
  assert.equal(manifest.options_ui.page, "options.html");
});

test("normalizeSettings fills preset defaults and strips Codex api_key", () => {
  const ds = normalizeSettings({ preset: "deepseek", api_key: "sk-abc" });
  assert.equal(ds.backend, "openai");
  assert.equal(ds.base_url, PRESETS.deepseek.baseUrl);
  assert.equal(ds.model, PRESETS.deepseek.model);
  assert.equal(ds.concurrency, 3);

  const codex = normalizeSettings({ preset: "codex", api_key: "should-strip", reasoning_effort: "high" });
  assert.equal(codex.api_key, "");
  assert.equal(codex.base_url, "");
  assert.equal(codex.reasoning_effort, "high");

  const fallback = normalizeSettings({ level: "bogus", paper: "a0", accent: "mars" });
  assert.equal(fallback.level, DEFAULT_SETTINGS.level);
  assert.equal(fallback.paper, DEFAULT_SETTINGS.paper);
  assert.equal(fallback.accent, DEFAULT_SETTINGS.accent);
});

test("summarizeSettings produces compact Chinese label", () => {
  const text = summarizeSettings({ preset: "deepseek", level: "gre", density: "compact", paper: "b5" });
  assert.match(text, /DeepSeek/);
  assert.match(text, /GRE/);
  assert.match(text, /省纸紧凑/);
  assert.match(text, /B5/);
});

test("parsePastedText extracts title, headings, quotes, and lists", () => {
  const sample = [
    "# Sample Article",
    "",
    "First paragraph with enough words to make a realistic news sentence about urban heat.",
    "",
    "## Background",
    "",
    "> A direct quotation spanning",
    "> two lines of text.",
    "",
    "- First bullet point item",
    "- Second bullet point item",
  ].join("\n");
  const { article, words } = parsePastedText("", sample);
  assert.equal(article.manual, true);
  assert.equal(article.title, "Sample Article");
  assert.deepEqual(
    article.blocks.map((b) => b.type),
    ["paragraph", "heading", "quote", "list_item", "list_item"],
  );
  assert.equal(article.blocks[2].text, "A direct quotation spanning two lines of text.");
  assert.equal(article.blocks[3].bullet, "•");
  assert.ok(words >= 30);
});

test("extractArticle is self-contained with no module imports (required for executeScript)", () => {
  const src = readFileSync(resolve("extension/extract.js"), "utf8");
  assert.equal(/^import\s/m.test(src), false);
  assert.ok(src.includes("export function extractArticle"));
  assert.equal(src.includes("ad-'"), false, "avoid broad substring [data-testid*='ad-'] matching lead-/head-/read-");
  for (const domain of ["economist.com", "nytimes.com", "theguardian.com", "substack.com", "reuters.com", "nature.com"]) {
    assert.ok(src.includes(domain), `expected support for ${domain}`);
  }
});
