#!/usr/bin/env node
// Automated Release & Studio Governance Consistency Check for foreign-press-pdf

import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const errors = [];
function check(cond, msg) {
  if (!cond) errors.push(msg);
}

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'extension', 'manifest.json'), 'utf8'));
const version = pkg.version;

check(/^\d+\.\d+\.\d+$/.test(version), `Invalid semver in package.json: "${version}"`);
check(lock.version === version, `package-lock.json root version (${lock.version}) !== package.json (${version})`);
check(
  lock.packages?.['']?.version === version,
  `package-lock.json packages[""].version (${lock.packages?.['']?.version}) !== package.json (${version})`
);
check(
  manifest.version === version,
  `extension/manifest.json version (${manifest.version}) !== package.json (${version})`
);

// Ensure no test scripts leaked into extension/ (which tools/package_windows.py ships directly).
const extFiles = fs.readdirSync(path.join(ROOT, 'extension'));
check(
  !extFiles.some((f) => /\.test\.|\.spec\./i.test(f)),
  'Test files must not be placed inside extension/ directory'
);

const requiredDocs = ['AGENTS.md', 'ROADMAP.md', 'CHANGELOG.md', 'BACKLOG.md', 'RELEASE.md', 'docs/ENGINEERING_CONSTITUTION.md'];
for (const doc of requiredDocs) {
  const p = path.join(ROOT, doc);
  check(fs.existsSync(p) && fs.statSync(p).size > 80, `Missing or empty required governance file: ${doc}`);
}

const decisionsDir = path.join(ROOT, 'docs', 'decisions');
check(
  fs.existsSync(decisionsDir) && fs.readdirSync(decisionsDir).some((f) => f.endsWith('.md')),
  'Missing ADR files under docs/decisions/*.md'
);

const changelogPath = path.join(ROOT, 'CHANGELOG.md');
if (fs.existsSync(changelogPath)) {
  const changelog = fs.readFileSync(changelogPath, 'utf8');
  const firstHeading = /^##\s+\[?v?(\d+\.\d+\.\d+)\]?/m.exec(changelog);
  check(
    Boolean(firstHeading && firstHeading[1] === version),
    `Latest CHANGELOG.md version (${firstHeading?.[1] ?? 'none'}) !== package.json (${version})`
  );
}

if (process.env.GITHUB_REF_TYPE === 'tag' && process.env.GITHUB_REF_NAME) {
  const expectedTag = `v${version}`;
  check(
    process.env.GITHUB_REF_NAME === expectedTag,
    `Git tag (${process.env.GITHUB_REF_NAME}) !== expected tag (${expectedTag})`
  );
}

const secretPatterns = [
  { name: 'OpenAI/DeepSeek key', re: /\bsk-[A-Za-z0-9]{20,}\b/ },
  { name: 'Groq key', re: /\bgsk_[A-Za-z0-9]{20,}\b/ },
  { name: 'Google API key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: 'Local Windows user path', re: new RegExp('[A-Za-z]:\\\\Users\\\\' + 'nunup', 'i') }
];

try {
  const tracked = execSync('git ls-files', { cwd: ROOT, encoding: 'utf8' })
    .split(/\r?\n/)
    .filter((f) => f && /\.(js|mjs|py|cs|json|md|yml|yaml|html|css|cmd|tex|sty)$/i.test(f));
  for (const rel of tracked) {
    const abs = path.join(ROOT, rel);
    if (!fs.existsSync(abs)) continue;
    const text = fs.readFileSync(abs, 'utf8');
    for (const pat of secretPatterns) {
      if (pat.re.test(text)) {
        errors.push(`Potential ${pat.name} detected in tracked file: ${rel}`);
      }
    }
  }
} catch {
  // git ls-files optional outside git checkout
}

if (errors.length > 0) {
  console.error('[verify:release] FAILED:');
  for (const err of errors) console.error(`  - ${err}`);
  process.exit(1);
}

console.log(`[verify:release] OK — version v${version} aligned across package.json, package-lock.json, extension/manifest.json, and CHANGELOG.md.`);
