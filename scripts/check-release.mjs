#!/usr/bin/env node
// Automated Release & Studio Governance Consistency Check for Foreign Press PDF

import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const errors = [];
function check(cond, msg) {
  if (!cond) errors.push(msg);
}

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "extension", "manifest.json"), "utf8"));
const pipelinePy = fs.readFileSync(path.join(ROOT, "host", "pipeline.py"), "utf8");
const pyVersionMatch = /^VERSION\s*=\s*["']([^"']+)["']/m.exec(pipelinePy);
const version = pkg.version;

check(/^\d+\.\d+\.\d+$/.test(version), `Invalid semver in package.json: "${version}"`);
check(manifest.version === version, `extension/manifest.json version (${manifest.version}) !== package.json (${version})`);
check(
  Boolean(pyVersionMatch && pyVersionMatch[1] === version),
  `host/pipeline.py VERSION (${pyVersionMatch?.[1] ?? "none"}) !== package.json (${version})`,
);

const samplePdf = path.join(ROOT, "examples", "sample.pdf");
check(
  fs.existsSync(samplePdf) && fs.readFileSync(samplePdf).subarray(0, 5).toString("ascii") === "%PDF-",
  "Missing or invalid examples/sample.pdf",
);

const requiredDocs = [
  "AGENTS.md",
  "ROADMAP.md",
  "CHANGELOG.md",
  "BACKLOG.md",
  "RELEASE.md",
  "docs/ENGINEERING_CONSTITUTION.md",
];
for (const doc of requiredDocs) {
  const p = path.join(ROOT, doc);
  check(fs.existsSync(p) && fs.statSync(p).size > 80, `Missing or empty required governance file: ${doc}`);
}

const decisionsDir = path.join(ROOT, "docs", "decisions");
check(
  fs.existsSync(decisionsDir) && fs.readdirSync(decisionsDir).some((f) => f.endsWith(".md")),
  "Missing ADR files under docs/decisions/*.md",
);

const changelogPath = path.join(ROOT, "CHANGELOG.md");
if (fs.existsSync(changelogPath)) {
  const changelog = fs.readFileSync(changelogPath, "utf8");
  const firstHeading = /^##\s+\[?v?(\d+\.\d+\.\d+)\]?/m.exec(changelog);
  check(
    Boolean(firstHeading && firstHeading[1] === version),
    `Latest CHANGELOG.md version (${firstHeading?.[1] ?? "none"}) !== package.json (${version})`,
  );
}

if (process.env.GITHUB_REF_TYPE === "tag" && process.env.GITHUB_REF_NAME) {
  const expectedTag = `v${version}`;
  check(
    process.env.GITHUB_REF_NAME === expectedTag,
    `Git tag (${process.env.GITHUB_REF_NAME}) !== expected tag (${expectedTag})`,
  );
}

const ciPath = path.join(ROOT, ".github", "workflows", "ci.yml");
check(fs.existsSync(ciPath) && fs.statSync(ciPath).size > 80, "Missing or empty .github/workflows/ci.yml");

// Extension UI & content-script safety checks: zero rem, font-size >= 12px, zero unsafe DOM sinks, self-contained extract.js
const extDir = path.join(ROOT, "extension");
for (const file of fs.readdirSync(extDir)) {
  const full = path.join(extDir, file);
  if (file.endsWith(".css")) {
    const css = fs.readFileSync(full, "utf8");
    check(!/\b\d+(?:\.\d+)?rem\b/i.test(css), `CSS rem unit forbidden in extension/${file}`);
    for (const m of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      check(Number(m[1]) >= 12, `extension/${file} uses font-size ${m[1]}px (< 12px minimum)`);
    }
  } else if (file.endsWith(".js")) {
    const js = fs.readFileSync(full, "utf8");
    check(!/\b(?:innerHTML|outerHTML|insertAdjacentHTML|eval)\b/.test(js), `Unsafe DOM/eval sink in extension/${file}`);
    check(!/\bnew\s+Function\b/.test(js), `new Function forbidden in extension/${file}`);
    if (file === "extract.js") {
      check(!/^import\s/m.test(js), "extension/extract.js must remain self-contained with zero import statements");
    }
  }
}

const secretPatterns = [
  { name: "OpenAI/Anthropic/DeepSeek key", re: /\b(?:sk-proj-|sk-svcacct-|sk-ant-|sk-)[A-Za-z0-9_-]{20,}\b/ },
  { name: "Groq key", re: /\bgsk_[A-Za-z0-9]{20,}\b/ },
  { name: "Google API key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: "GitHub token", re: /\b(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{40,})\b/ },
  { name: "AWS access key", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "HuggingFace token", re: /\bhf_[A-Za-z0-9]{25,}\b/ },
  {
    name: "Personal OS home path",
    re: /(?:[A-Za-z]:[\\/]Users[\\/](?!Public\b|Default\b|All Users\b|runneradmin\b|YourName\b|username\b|user\b)[A-Za-z0-9._-]+|\/Users\/(?!Shared\b|runner\b|username\b|user\b)[A-Za-z0-9._-]+)/i,
  },
];

try {
  const tracked = execSync("git ls-files", { cwd: ROOT, encoding: "utf8" })
    .split(/\r?\n/)
    .filter((f) => f && f !== "scripts/check-release.mjs" && /\.(ts|tsx|js|mjs|cjs|json|md|yml|yaml|html|css|py|cs|cmd|sty|tex)$/i.test(f));
  for (const rel of tracked) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) continue;
    const text = fs.readFileSync(abs, "utf8");
    for (const pat of secretPatterns) {
      if (pat.re.test(text)) {
        errors.push(`Potential ${pat.name} detected in tracked file: ${rel}`);
      }
    }
  }
} catch {
  // git ls-files optional outside git checkout
}

// Single-file complexity ratchet across JS/Python/C# production files (defaultMaxLines=800; legacy ceilings only move downward)
const RATCHET_PATH = path.join(ROOT, "scripts", "complexity-ratchet.json");
const RATCHET_SKIP_DIRS = new Set([
  "node_modules", ".git", "dist", "build", "release", "coverage",
  "tests", "test", "__tests__", "fixtures", "e2e",
]);
const RATCHET_PROD_RE = /\.(ts|tsx|js|jsx|mjs|cjs|go|py|cs)$/i;
const RATCHET_TEST_RE = /\.d\.ts$|\.(test|spec)\.[^.]+$|_test\.go$|^test_.*\.py$/i;

function scanProdLines(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (RATCHET_SKIP_DIRS.has(ent.name)) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) scanProdLines(full, out);
    else if (ent.isFile() && RATCHET_PROD_RE.test(ent.name) && !RATCHET_TEST_RE.test(ent.name)) {
      const rel = path.relative(ROOT, full).replace(/\\/g, "/");
      const lines = fs.readFileSync(full, "utf8").replace(/\r\n/g, "\n").split("\n").length;
      out.push({ rel, lines });
    }
  }
  return out;
}

check(fs.existsSync(RATCHET_PATH), "Missing scripts/complexity-ratchet.json — run workspace check-ratchet.mjs --install-repo.");
if (fs.existsSync(RATCHET_PATH)) {
  const ratchet = JSON.parse(fs.readFileSync(RATCHET_PATH, "utf8"));
  const defaultMax = Number(ratchet.defaultMaxLines ?? 800);
  const ceilings = ratchet.legacyCeilings ?? {};
  const prodFiles = scanProdLines(ROOT);

  if (process.argv.includes("--tighten-ratchet")) {
    const lineMap = new Map(prodFiles.map((f) => [f.rel, f.lines]));
    const nextCeilings = {};
    for (const rel of Object.keys(ceilings).sort()) {
      const cur = lineMap.get(rel);
      if (cur !== undefined && cur > defaultMax) {
        nextCeilings[rel] = Math.min(Number(ceilings[rel]), cur);
      }
    }
    fs.writeFileSync(
      RATCHET_PATH,
      `${JSON.stringify({ schemaVersion: 1, defaultMaxLines: defaultMax, legacyCeilings: nextCeilings }, null, 2)}\n`,
      "utf8",
    );
    console.log("[verify:release] Tightened scripts/complexity-ratchet.json downward.");
  }

  const activeCeilings = JSON.parse(fs.readFileSync(RATCHET_PATH, "utf8")).legacyCeilings ?? {};
  for (const { rel, lines } of prodFiles) {
    const hasLegacy = Object.prototype.hasOwnProperty.call(activeCeilings, rel);
    const ceiling = hasLegacy ? Number(activeCeilings[rel]) : defaultMax;
    if (lines > ceiling) {
      errors.push(
        `[ratchet] ${rel} has ${lines} lines (ceiling ${ceiling}). Extract a cohesive submodule with unit tests instead of adding inline patches.`,
      );
    }
  }
}

if (errors.length > 0) {
  console.error("[verify:release] FAILED:");
  for (const err of errors) console.error(`  - ${err}`);
  process.exit(1);
}

console.log(`[verify:release] OK — version v${version} aligned across package.json, extension/manifest.json, host/pipeline.py, complexity ratchet, and CHANGELOG.md.`);
