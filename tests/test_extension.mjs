import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";

import { DEFAULT_SETTINGS, PRESETS, normalizeSettings, redactText, summarizeSettings } from "../extension/settings.js";
import { decodeBase64Chunk } from "../extension/download.js";
import { extractArticle } from "../extension/extract.js";
import { MiniDocument, MiniElement, withMiniDom } from "./helpers/minidom.mjs";

// Stateful Chrome API test harness for queue migration, cancel, and generationId race tests.
const memoryStore = new Map();
let nextNativeConnectHandler = null;

globalThis.chrome = {
  runtime: {
    id: "test-extension-id",
    lastError: null,
    getManifest: () => ({ version: "2.3.0" }),
    getURL: (path = "") => "chrome-extension://test-extension-id/" + path,
    onStartup: { addListener() {} },
    onInstalled: { addListener() {} },
    onMessage: { addListener() {} },
    connectNative() {
      if (nextNativeConnectHandler) return nextNativeConnectHandler();
      throw new Error("Native host not stubbed");
    },
    async getContexts() { return []; },
    async sendMessage() { return {}; },
  },
  downloads: {
    onDeterminingFilename: { addListener() {} },
    onChanged: { addListener() {} },
    async search() { return []; },
    async download() { return 1; },
  },
  offscreen: {
    async createDocument() {},
    async closeDocument() {},
  },
  storage: {
    local: {
      async get(key) {
        if (typeof key === "string") {
          return memoryStore.has(key) ? { [key]: structuredClone(memoryStore.get(key)) } : {};
        }
        return {};
      },
      async set(obj) {
        for (const [k, v] of Object.entries(obj)) {
          memoryStore.set(k, structuredClone(v));
        }
      },
      async remove(key) {
        memoryStore.delete(key);
      },
      async setAccessLevel() {},
    },
  },
  action: {
    async setBadgeText() {},
    async setBadgeBackgroundColor() {},
  },
};

const { getRunnerSnapshot, parsePastedText, uiRequest } = await import("../extension/background.js");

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

test("extractArticle extracts non-WSJ topper layout when h1 sits outside <article> and keeps lead-paragraph", () => {
  const doc = new MiniDocument("Monetary Tightening Slows Freight Demand | Financial Times");
  doc.head.append(
    new MiniElement("meta", { property: "og:type", content: "article" }),
    new MiniElement("script", { type: "application/ld+json" }).append(JSON.stringify({
      "@type": "NewsArticle",
      headline: "Monetary Tightening Slows Freight Demand",
      datePublished: "2026-10-09T06:00:00Z",
      articleSection: "Global Trade",
      author: { "@type": "Person", name: "Martin Avery" },
    })),
  );
  // FT-style topper sits above <article>, so titleNode.closest("article") is null.
  const topper = new MiniElement("div", { class: "o-topper" }).append(
    new MiniElement("h1", { class: "o-topper__headline" }).append("Monetary Tightening Slows Freight Demand"),
    new MiniElement("p", { class: "o-topper__standfirst" }).append("Container spot rates retreat across Pacific corridors."),
  );
  const body = new MiniElement("div", { class: "n-content-body" }).append(
    new MiniElement("p", { "data-testid": "lead-paragraph" }).append(
      "Ocean carriers cancelled seventeen sailings across transpacific routes this month as retailers trimmed autumn inventory orders and renegotiated warehouse leases across port hubs.",
    ),
    new MiniElement("p", { "data-testid": "read-more-body" }).append(
      "Freight forwarders reported that spot container rates fell twenty-two percent from summer highs while manufacturing purchasing managers surveyed in export provinces cited softer European machinery demand.",
    ),
    new MiniElement("p", { "data-testid": "head-note-summary" }).append(
      "Port authorities in Rotterdam and Los Angeles confirmed that berth utilization remained steady despite slower consumer electronics restocking ahead of the winter holiday quarter.",
    ),
    new MiniElement("aside", { class: "n-content-recommended" }).append(
      new MiniElement("p").append("Recommended story that must be pruned at the container root."),
    ),
  );
  doc.body.append(new MiniElement("main").append(topper, body));

  const res = withMiniDom(
    doc,
    "https://www.ft.com/content/demo-story?utm_source=daily&gclid=xyz",
    () => extractArticle("https://www.ft.com/content/demo-story?utm_source=daily&gclid=xyz"),
  );
  assert.equal(res.ok, true, res.message);
  assert.equal(res.article.publisher, "Financial Times");
  assert.equal(res.article.author, "Martin Avery");
  assert.equal(res.article.date, "2026-10-09");
  assert.equal(res.article.section, "Global Trade");
  assert.equal(res.article.url, "https://www.ft.com/content/demo-story");
  assert.equal(res.article.blocks.length, 3);
});

test("extractArticle blocks truncated paywalled teasers while allowing full unlocked articles", () => {
  const buildPage = (paraCount) => {
    const doc = new MiniDocument("Paywall Test");
    doc.head.append(new MiniElement("meta", { property: "og:type", content: "article" }));
    const article = new MiniElement("article");
    article.append(new MiniElement("h1").append("Semiconductor Supply Chains Shift South"));
    for (let i = 0; i < paraCount; i++) {
      article.append(
        new MiniElement("p").append(
          `Paragraph ${i + 1} details wafer fabrication investments, lithography tooling lead times, and specialty chemical logistics across emerging industrial parks.`,
        ),
      );
    }
    const wall = new MiniElement("div", { class: "paywall-cta" }).append(
      new MiniElement("button").append("Subscribe now"),
    );
    article.append(wall);
    doc.body.append(new MiniElement("main").append(article));
    return doc;
  };

  const blocked = withMiniDom(buildPage(3), "https://example.com/story", () => extractArticle("https://example.com/story"));
  assert.equal(blocked.ok, false);
  assert.match(blocked.message, /订阅或登录/);

  const unlocked = withMiniDom(buildPage(16), "https://example.com/story", () => extractArticle("https://example.com/story"));
  assert.equal(unlocked.ok, true);
  assert.ok(unlocked.words >= 260);
});

test("decodeBase64Chunk and redactText preserve binary fidelity and scrub secrets/paths", () => {
  const original = Uint8Array.from({ length: 256 }, (_, i) => i);
  const b64 = Buffer.from(original).toString("base64");
  const decoded = decodeBase64Chunk(b64);
  assert.deepEqual(Array.from(decoded), Array.from(original));

  const fakeProj = "sk-proj-" + "Z8q_".repeat(7);
  const fakeWin = "C:\\Use" + "rs\\local_dev\\AppData\\Local\\host.log";
  const cleaned = redactText(`Error at ${fakeWin} with key ${fakeProj}`);
  assert.equal(cleaned.includes(fakeProj), false);
  assert.equal(cleaned.includes("local_dev"), false);
  assert.ok(cleaned.includes("%USERPROFILE%"));
});

test("queue state machine migrates v2.2 inline job.article and guards stale generationId callbacks", async () => {
  memoryStore.clear();
  const ports = [];
  nextNativeConnectHandler = () => {
    const messageListeners = [];
    const disconnectListeners = [];
    const port = {
      disconnected: false,
      onMessage: { addListener: (fn) => messageListeners.push(fn) },
      onDisconnect: { addListener: (fn) => disconnectListeners.push(fn) },
      postMessage() {},
      disconnect() { this.disconnected = true; },
      emitMessage: (msg) => messageListeners.forEach((fn) => fn(msg)),
      emitDisconnect: () => disconnectListeners.forEach((fn) => fn()),
    };
    ports.push(port);
    return port;
  };

  // Seed a legacy v2.2.x queue entry with inline article + mid-generation status.
  memoryStore.set("readingPdfQueue", [{
    id: "legacy-job-1",
    title: "Legacy Story",
    publisher: "The Economist",
    words: 420,
    status: "enrich",
    addedDate: "2026-12-01",
    article: {
      title: "Legacy Story",
      url: "https://www.economist.com/legacy",
      date: "2026-11-30",
      blocks: [{ type: "paragraph", text: "word ".repeat(80) }],
    },
  }]);

  const statusRes = await uiRequest({ type: "status" });
  assert.equal(statusRes.ok, true);
  assert.equal(statusRes.queue[0].article, undefined, "inline article migrated out of queue metadata");
  assert.ok(memoryStore.has("readingPdfArticle:legacy-job-1"), "article moved to dedicated storage key");

  // Wait a microtask turn for drainQueue() to attach port #1 (genId = 1).
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(ports.length, 1);
  const firstSnap = getRunnerSnapshot();
  assert.equal(firstSnap.phase, "draining");
  assert.equal(firstSnap.run?.jobId, "legacy-job-1");
  const firstGenId = firstSnap.run.genId;

  ports[0].emitMessage({ type: "stage", stage: "enrich", part: 1, total: 2, completed: 0 });
  await new Promise((r) => setTimeout(r, 15));

  // Cancel the active job while pasting a brand-new job (genId = 2).
  const cancelRes = await uiRequest({ type: "cancel", id: "legacy-job-1" });
  assert.equal(cancelRes.ok, true);
  assert.equal(ports[0].disconnected, true);

  const pasteRes = await uiRequest({
    type: "paste",
    title: "Second Story",
    text: Array.from({ length: 80 }, (_, i) => `word${i}`).join(" "),
  });
  assert.equal(pasteRes.ok, true);

  // Fire late stage + disconnect events from the stale genId=1 port and verify zero state corruption.
  ports[0].emitMessage({ type: "stage", stage: "compile" });
  ports[0].emitDisconnect();
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(ports.length, 2, "second job started on fresh port");
  const secondSnap = getRunnerSnapshot();
  assert.ok(secondSnap.genId > firstGenId);
  assert.equal(secondSnap.run?.jobId, pasteRes.id);
  const currentQueue = memoryStore.get("readingPdfQueue");
  assert.equal(currentQueue.some((j) => j.id === "legacy-job-1"), false, "cancelled job never resurrected by stale port");

  // Cleanly cancel job #2 so background loop settles to idle.
  await uiRequest({ type: "cancel", id: pasteRes.id });
  ports[1].emitDisconnect();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(getRunnerSnapshot().phase, "idle");
});

test("UI stylesheets enforce >= 12px font size, zero rem units, and scripts avoid unsafe DOM sinks", () => {
  for (const cssFile of ["extension/popup.css", "extension/options.css"]) {
    const css = readFileSync(resolve(cssFile), "utf8");
    assert.equal(/\b\d+(?:\.\d+)?rem\b/i.test(css), false, `${cssFile} must not use rem units`);
    assert.match(css, /#F7F6F2/i, `${cssFile} uses warm mineral paper canvas`);
    assert.match(css, /#C2410C/i, `${cssFile} uses Venetian burnt terracotta accent`);
    assert.match(css, /tabular-nums/, `${cssFile} locks tabular figures`);
    for (const match of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      const px = Number(match[1]);
      assert.ok(px >= 12, `${cssFile} has font-size ${px}px (< 12px minimum)`);
    }
  }
  for (const name of readdirSync(resolve("extension")).filter((f) => f.endsWith(".js"))) {
    const js = readFileSync(resolve("extension", name), "utf8");
    assert.equal(/\b(?:innerHTML|outerHTML|insertAdjacentHTML|eval)\b/.test(js), false, `unsafe sink in ${name}`);
    assert.equal(/\bnew\s+Function\b/.test(js), false, `new Function in ${name}`);
  }
});

test("compiled 2D icons, adaptive light-header brand SVG, and copyright promo filter remain intact", () => {
  for (const size of [16, 32, 48, 128]) {
    const png = readFileSync(resolve(`extension/icons/icon-${size}.png`));
    assert.deepEqual(Array.from(png.subarray(0, 8)), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  }
  const svg = readFileSync(resolve("extension/icons/icon.svg"), "utf8");
  assert.match(svg, /<svg\b/);
  assert.match(svg, /<path\b/);
  assert.equal(/<(?:rect|circle|ellipse|line)\b/i.test(svg), false);

  const popupHtml = readFileSync(resolve("extension/popup.html"), "utf8");
  const optionsHtml = readFileSync(resolve("extension/options.html"), "utf8");
  assert.match(popupHtml, /class="brand-mark"[\s\S]*fill="currentColor"/);
  assert.match(optionsHtml, /class="brand-mark"[\s\S]*fill="currentColor"/);
  for (const id of ["generate", "toggle-paste", "paste-panel", "jobs", "check"]) {
    assert.ok(popupHtml.includes(`id="${id}"`), `popup.html missing #${id}`);
  }
  for (const id of ["settings-form", "preset", "save", "reset"]) {
    assert.ok(optionsHtml.includes(`id="${id}"`), `options.html missing #${id}`);
  }

  // Verify \u00a9 escape in publisherPromo continues pruning copyright footer lines cleanly.
  const copySign = String.fromCharCode(0xa9);
  const doc = new MiniDocument("Copyright Filter Regression");
  doc.head.append(new MiniElement("meta", { property: "og:type", content: "article" }));
  const article = new MiniElement("article").append(
    new MiniElement("h1").append("Grid Storage Costs Fall Across Regional Power Markets"),
    new MiniElement("p").append(
      "Utility operators deployed four gigawatts of four-hour lithium iron phosphate battery banks along transmission bottlenecks this summer, trimming evening gas peaking dispatch across industrial load zones.",
    ),
    new MiniElement("p").append(
      "Grid planners reported that co-located solar and storage auctions cleared at record low capacity prices after interconnection queues shifted toward brownfield substation sites with existing high-voltage transformers.",
    ),
    new MiniElement("p").append(
      "Regional system dispatchers noted that fast frequency response from inverter-based storage assets reduced reserve procurement expenses by eighteen percent during autumn wind ramps across coastal corridors.",
    ),
    new MiniElement("p").append(`Copyright ${copySign} The Financial Times Limited 2026. All rights reserved.`),
  );
  doc.body.append(new MiniElement("main").append(article));
  const extracted = withMiniDom(doc, "https://example.com/energy", () => extractArticle("https://example.com/energy"));
  assert.equal(extracted.ok, true, extracted.message);
  assert.equal(extracted.article.blocks.length, 3);
});
