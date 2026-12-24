#!/usr/bin/env node
// Deterministic 10x-scale hot-path benchmark & budget gate for Foreign Press PDF.
// Uses the studio bench-harness when run inside the workspace, with an identical
// built-in fallback so standalone git clones and GitHub Actions CI run dependency-free.

import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { MiniDocument, MiniElement, withMiniDom } from "../tests/helpers/minidom.mjs";
import { extractArticle } from "../extension/extract.js";
import { decodeBase64Chunk } from "../extension/download.js";
import { parsePastedText } from "../extension/paste.js";

function fallbackHarness() {
  const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))] || 0;
  const r3 = (n) => Math.round(n * 1000) / 1000;
  return {
    async runBenchmark(name, fn, { warmup = 6, iterations = 30 } = {}) {
      for (let i = 0; i < warmup; i++) await fn();
      const heapBefore = process.memoryUsage().heapUsed;
      const samples = new Array(iterations);
      for (let i = 0; i < iterations; i++) {
        const t0 = performance.now();
        await fn();
        samples[i] = performance.now() - t0;
      }
      const sorted = samples.slice().sort((a, b) => a - b);
      return {
        name,
        iterations,
        p50Ms: r3(pct(sorted, 50)),
        p95Ms: r3(pct(sorted, 95)),
        p99Ms: r3(pct(sorted, 99)),
        heapDeltaMb: r3((process.memoryUsage().heapUsed - heapBefore) / (1024 * 1024)),
      };
    },
    assertBudget(res, budget = {}) {
      if (typeof budget.maxP50Ms === "number" && res.p50Ms > budget.maxP50Ms) {
        throw new Error(`[bench] ${res.name} P50 ${res.p50Ms}ms > ${budget.maxP50Ms}ms`);
      }
      if (typeof budget.maxP99Ms === "number" && res.p99Ms > budget.maxP99Ms) {
        throw new Error(`[bench] ${res.name} P99 ${res.p99Ms}ms > ${budget.maxP99Ms}ms`);
      }
      if (typeof budget.maxHeapDeltaMb === "number" && res.heapDeltaMb > budget.maxHeapDeltaMb) {
        throw new Error(`[bench] ${res.name} heapDelta ${res.heapDeltaMb}MB > ${budget.maxHeapDeltaMb}MB`);
      }
      return res;
    },
  };
}

const harness = await import(new URL("../../scripts/bench-harness.mjs", import.meta.url))
  .catch(() => fallbackHarness());

function build10xDom() {
  const doc = new MiniDocument("How Grid Storage Reshapes Peak Electricity Markets | Northbridge Review");
  doc.head.append(
    new MiniElement("meta", { property: "og:type", content: "article" }),
    new MiniElement("meta", { property: "og:site_name", content: "Northbridge Review" }),
    new MiniElement("script", { type: "application/ld+json" }).append(JSON.stringify({
      "@context": "https://schema.org",
      "@type": "NewsArticle",
      headline: "How Grid Storage Reshapes Peak Electricity Markets",
      datePublished: "2026-11-18T09:30:00Z",
      articleSection: "Energy & Finance",
      author: [{ "@type": "Person", name: "Clara Vance" }],
      publisher: { "@type": "Organization", name: "Northbridge Review" },
    })),
  );

  const nav = new MiniElement("nav");
  for (let i = 0; i < 60; i++) {
    nav.append(new MiniElement("li").append(new MiniElement("a", { href: `/sec-${i}` }).append(`Section ${i}`)));
  }
  doc.body.append(nav);

  const main = new MiniElement("main");
  const outer = new MiniElement("div", { class: "layout-shell" });
  const articleWrap = new MiniElement("div", { class: "story-grid" });
  const bodyCol = new MiniElement("div", { class: "prose-wrapper" });
  const innerFlow = new MiniElement("div", { class: "prose-flow" });
  articleWrap.append(
    new MiniElement("h1").append("How Grid Storage Reshapes Peak Electricity Markets"),
    new MiniElement("p", { class: "standfirst" }).append(
      "Utilities are replacing gas peaker turbines with four-hour lithium iron phosphate batteries that arbitrage midday solar surpluses.",
    ),
  );

  for (let s = 0; s < 18; s++) {
    const sec = new MiniElement("section", { class: `chapter-${s}` });
    const secInner = new MiniElement("div", { class: "chapter-body" });
    secInner.append(new MiniElement("h2").append(`Chapter ${s + 1}: Regional Dispatch Economics`));
    for (let p = 0; p < 10; p++) {
      const idx = s * 10 + p + 1;
      const para = new MiniElement("p", { "data-testid": idx === 1 ? "lead-paragraph" : `para-${idx}` });
      if (p % 4 === 0) {
        para.append(
          `Paragraph ${idx} examines how wholesale auctions clear when battery operators bid negative marginal costs during morning ramps, `,
          new MiniElement("a", { href: "https://northbridge.example/report" }).append("according to grid filings"),
          " compiled across ",
          new MiniElement("strong").append("twelve regional transmission organizations"),
          " over the past winter.",
        );
      } else {
        para.append(
          `Paragraph ${idx} tracks capital expenditure declines, transformer procurement queues, and interconnection deposits across industrial corridors where evening demand spikes previously forced emergency thermal dispatch at punitive clearing prices.`,
        );
      }
      secInner.append(para);
    }
    const aside = new MiniElement("aside", { class: "related-content" });
    for (let r = 0; r < 15; r++) {
      aside.append(
        new MiniElement("div", { class: "rec-card" }).append(
          new MiniElement("span", { class: "kicker" }).append("Briefing"),
          new MiniElement("p").append(
            new MiniElement("a", { href: `/rel-${s}-${r}` }).append(
              `Related dispatch note ${s}-${r} on regional capacity markets and transmission tariffs`,
            ),
          ),
        ),
      );
    }
    sec.append(secInner, aside);
    innerFlow.append(sec);
  }
  bodyCol.append(innerFlow);

  const comments = new MiniElement("section", { id: "comments" });
  for (let c = 0; c < 120; c++) {
    comments.append(
      new MiniElement("div", { class: "comment-item" }).append(
        new MiniElement("span", { class: "author" }).append(`Reader ${c}`),
        new MiniElement("p").append(
          `Reader comment ${c} debating residential time-of-use tariffs and heat pump adoption curves in cold climates.`,
        ),
      ),
    );
  }

  articleWrap.append(bodyCol, comments);
  outer.append(articleWrap);
  main.append(outer);
  doc.body.append(main);
  const totalNodes = doc.indexTree();
  return { doc, totalNodes, url: "https://northbridge.example/energy/2026/11/18/grid-storage?utm_source=newsletter&fbclid=123" };
}

const { doc, totalNodes, url } = build10xDom();
const sample = withMiniDom(doc, url, () => extractArticle(url));
assert.equal(sample.ok, true, sample.message);
assert.equal(sample.article.blocks.length, 198);

const domBench = await harness.runBenchmark(
  `extractArticle-10x-DOM(${totalNodes}-nodes)`,
  () => withMiniDom(doc, url, () => extractArticle(url)),
  { warmup: 8, iterations: 40 },
);
harness.assertBudget(domBench, { maxP50Ms: 14, maxP99Ms: 28, maxHeapDeltaMb: 24 });

const rawChunk = Buffer.alloc(480 * 1024, 0x5a).toString("base64");
const pdfChunks = Array.from({ length: 21 }, () => rawChunk);
const b64Bench = await harness.runBenchmark(
  "decodeBase64Chunk-10MB-PDF(21x480KB)",
  () => pdfChunks.map(decodeBase64Chunk),
  { warmup: 3, iterations: 20 },
);
harness.assertBudget(b64Bench, { maxP50Ms: 18, maxP99Ms: 40, maxHeapDeltaMb: 64 });

const longMarkdown = Array.from(
  { length: 160 },
  (_, i) => (i % 10 === 0 ? `## Section ${i / 10 + 1}` : `Paragraph ${i} analyzes grid storage economics, peak electricity auctions, and long-duration battery capacity procurement across industrial markets in North America and Europe.`),
).join("\n\n");
const pasteBench = await harness.runBenchmark(
  "parsePastedText-10x-Markdown(160-blocks)",
  () => parsePastedText("Grid Storage Report", longMarkdown),
  { warmup: 6, iterations: 40 },
);
harness.assertBudget(pasteBench, { maxP50Ms: 6, maxP99Ms: 15, maxHeapDeltaMb: 16 });

for (const row of [domBench, b64Bench, pasteBench]) {
  console.log(`[bench] ${row.name}: P50=${row.p50Ms}ms P95=${row.p95Ms}ms P99=${row.p99Ms}ms heapDelta=${row.heapDeltaMb}MB`);
}
