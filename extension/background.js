import { extractArticle } from "./extract.js";
import { loadSettings, normalizeSettings } from "./settings.js";

const HOST = "com.foreign_press.reading_pdf";
const TRUSTED_PAGES = new Set([
  chrome.runtime.getURL("popup.html"),
  chrome.runtime.getURL("options.html"),
]);
const QUEUE = "readingPdfQueue";
const EXTRA_BLOBS = "readingPdfExtraBlobs";
const ARTICLE_PREFIX = "readingPdfArticle:";
const GENERATING = new Set(["connect", "brief", "enrich", "layout", "compile"]);
const MAX_OPEN_JOBS = 32;
const MAX_HISTORY = 16;

let writes = Promise.resolve();
let offscreenOperations = Promise.resolve();
let recovery;
let pumping = false;
let wakeRequested = false;
let activePort = null;
let activeJobId = null;
const cancelledJobs = new Set();

const articleKey = (id) => ARTICLE_PREFIX + id;

async function getQueue() {
  return (await chrome.storage.local.get(QUEUE))[QUEUE] || [];
}

async function getArticle(id) {
  return (await chrome.storage.local.get(articleKey(id)))[articleKey(id)] || null;
}

async function saveArticle(id, article) {
  await chrome.storage.local.set({ [articleKey(id)]: article });
}

async function deleteArticle(id) {
  await chrome.storage.local.remove(articleKey(id)).catch(() => {});
}

function editQueue(edit) {
  const change = writes.catch(() => {}).then(async () => {
    const current = await getQueue();
    const edited = edit(current);
    if (edited === current) return current;
    const history = edited.filter((job) => job.status === "done").slice(-MAX_HISTORY);
    const next = edited.filter((job) => job.status !== "done" || history.includes(job));
    await chrome.storage.local.set({ [QUEUE]: next });
    const keptIds = new Set(next.map((job) => job.id));
    for (const old of current) {
      if (!keptIds.has(old.id)) await deleteArticle(old.id);
    }
    const open = next.filter((job) => job.status !== "done" && job.status !== "error").length;
    await Promise.allSettled([
      chrome.action.setBadgeText({ text: open ? String(open) : "" }),
      chrome.action.setBadgeBackgroundColor({ color: "#2c536c" }),
    ]);
    return next;
  });
  writes = change;
  return change;
}

function editJob(id, edit) {
  return editQueue((queue) => {
    const current = queue.find((job) => job.id === id);
    if (!current) return queue;
    const next = edit(current);
    return next === current ? queue : queue.map((job) => (job === current ? next : job));
  });
}

function setJob(id, status, fields = {}) {
  return editJob(id, (job) => ({ ...job, status, ...fields }));
}

function requeue(job) {
  return {
    id: job.id,
    title: job.title,
    publisher: job.publisher,
    words: job.words,
    url: job.url || "",
    publishDate: job.publishDate || "",
    addedDate: job.addedDate,
    status: "queued",
  };
}

function hostError(details = "") {
  if (/not found|access.*forbidden|not allowed|failed to start|does not exist/i.test(details)) {
    return "浏览器未连接本机助手。请先运行安装包里的 setup-win.cmd。";
  }
  return "本机助手已断开。可以重试，或重新运行 setup-win.cmd 检查连接。";
}

function makePdf(job, article, settings) {
  return new Promise((resolve, reject) => {
    if (cancelledJobs.has(job.id)) {
      reject(new Error("__CANCELLED__"));
      return;
    }
    const connection = chrome.runtime.connectNative(HOST);
    activePort = connection;
    activeJobId = job.id;
    const chunks = [];
    const extras = new Map();
    let settled = false;

    function finish(error, value) {
      if (settled) return;
      settled = true;
      if (activePort === connection) {
        activePort = null;
        activeJobId = null;
      }
      try { connection.disconnect(); } catch { /* Port may already be closed. */ }
      if (error) reject(new Error(error));
      else resolve(value);
    }

    connection.onDisconnect.addListener(() => {
      const message = chrome.runtime.lastError?.message || "";
      if (activePort === connection) {
        activePort = null;
        activeJobId = null;
      }
      if (!settled) {
        settled = true;
        reject(new Error(cancelledJobs.has(job.id) ? "__CANCELLED__" : hostError(message)));
      }
    });

    connection.onMessage.addListener((message) => {
      if (settled) return;
      if (message.type === "stage" && GENERATING.has(message.stage)) {
        const { part, total, attempt, completed, reused, retrying, resources, review } = message;
        const fields = {};
        if (message.stage === "enrich") {
          Object.assign(fields, {
            part,
            total,
            attempt,
            completed: completed ?? Math.max(0, (part || 1) - 1),
            reused,
            retrying,
          });
        } else if (message.stage === "compile") {
          fields.resources = Boolean(resources);
          fields.review = Boolean(review);
        }
        setJob(job.id, message.stage, fields).catch(console.error);
      } else if (message.type === "chunk") {
        if (message.index !== chunks.length || typeof message.data !== "string" ||
            message.data.length > 700000 || chunks.length >= 32) {
          finish("PDF 传输不完整。请重试。");
          return;
        }
        chunks.push(message.data);
      } else if (message.type === "extra") {
        if (!["anki", "markdown", "tex"].includes(message.kind) || typeof message.data !== "string" ||
            message.data.length > 700000) {
          return;
        }
        let entry = extras.get(message.kind);
        if (!entry) {
          entry = { kind: message.kind, ext: message.ext, mime: message.mime, parts: message.parts, chunks: [] };
          extras.set(message.kind, entry);
        }
        if (message.index === entry.chunks.length && entry.chunks.length < 16) {
          entry.chunks.push(message.data);
        }
      } else if (message.type === "complete") {
        if (message.parts !== chunks.length || chunks.length === 0) {
          finish("PDF 传输不完整。请重试。");
          return;
        }
        const readyExtras = [];
        for (const entry of extras.values()) {
          if (entry.chunks.length === entry.parts && entry.parts > 0) {
            readyExtras.push(entry);
          }
        }
        finish(null, {
          chunks,
          extras: readyExtras,
          warnings: Boolean(message.warnings),
          warningMessages: Array.isArray(message.warningMessages) ? message.warningMessages.slice(0, 6) : [],
        });
      } else if (message.type === "error") {
        finish(message.message || "本机助手未能生成 PDF。");
      }
    });

    try {
      connection.postMessage({ action: "generate", article, settings });
    } catch (error) {
      finish(hostError(error.message));
    }
  });
}

function todayLocal() {
  const date = new Date();
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, "0")).join("-");
}

function safeBaseName(job) {
  const publishDate = job.publishDate || "";
  const parsed = new Date(publishDate + "T00:00:00Z");
  const dated = /^\d{4}-\d{2}-\d{2}$/.test(publishDate) && Number.isFinite(parsed.valueOf()) &&
    parsed.toISOString().slice(0, 10) === publishDate;
  const stamp = (dated ? publishDate : job.addedDate || todayLocal()).replaceAll("-", "");
  const cleaned = String(job.title || "").replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ").replace(/^[.\s]+|[.\s]+$/g, "");
  const short = Array.from(cleaned).slice(0, 72).join("").replace(/[.\s]+$/g, "");
  return "外刊精读/" + stamp + " " + (short || "外刊精读讲义");
}

function safeFilename(job, ext = "pdf") {
  return safeBaseName(job) + "." + ext;
}

function withOffscreen(operation) {
  const task = offscreenOperations.catch(() => {}).then(operation);
  offscreenOperations = task;
  return task;
}

function createBlobUrl(chunks, mime = "application/pdf") {
  return withOffscreen(async () => {
    const open = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
    if (!open.length) {
      await chrome.offscreen.createDocument({
        url: "download.html",
        reasons: ["BLOBS"],
        justification: "Create a temporary Blob URL for the generated reading file.",
      });
    }
    try {
      const reply = await chrome.runtime.sendMessage({ target: "download", action: "create", chunks, mime });
      if (!reply?.url?.startsWith("blob:" + chrome.runtime.getURL(""))) {
        throw new Error("无法创建文件下载。请重试。");
      }
      return reply.url;
    } catch (error) {
      if (!open.length) await chrome.offscreen.closeDocument().catch(() => {});
      throw error;
    }
  });
}

function releaseBlobUrl(url) {
  if (!url) return Promise.resolve();
  return withOffscreen(async () => {
    const reply = await chrome.runtime.sendMessage({ target: "download", action: "release", url }).catch(() => null);
    if (reply?.empty) await chrome.offscreen.closeDocument().catch(() => {});
  });
}

async function trackExtraBlob(url, filename) {
  const current = (await chrome.storage.local.get(EXTRA_BLOBS))[EXTRA_BLOBS] || {};
  current[url] = filename;
  await chrome.storage.local.set({ [EXTRA_BLOBS]: current }).catch(() => {});
}

async function lookupExtraFilename(url) {
  const current = (await chrome.storage.local.get(EXTRA_BLOBS))[EXTRA_BLOBS] || {};
  return current[url] || null;
}

async function releaseExtraDownload(downloadUrl) {
  if (!downloadUrl) return;
  const current = (await chrome.storage.local.get(EXTRA_BLOBS))[EXTRA_BLOBS] || {};
  if (Object.hasOwn(current, downloadUrl)) {
    delete current[downloadUrl];
    await chrome.storage.local.set({ [EXTRA_BLOBS]: current }).catch(() => {});
    await releaseBlobUrl(downloadUrl);
  }
}

async function settleDownload(id, terminalState) {
  const [item] = await chrome.downloads.search({ id });
  const state = terminalState || item?.state;
  if (state !== "complete" && state !== "interrupted") return;

  let url;
  let completedJobId;
  await editQueue((queue) => {
    const job = queue.find((entry) => entry.status === "download" && entry.downloadId === id);
    if (!job) return queue;
    url = job.blobUrl;
    const { blobUrl, ...summary } = job;
    let next;
    if (state === "complete") {
      completedJobId = job.id;
      next = {
        id: job.id,
        title: job.title,
        publisher: job.publisher,
        words: job.words,
        status: "done",
        downloadId: id,
        warnings: Boolean(job.warnings),
        warningMessages: job.warningMessages || [],
      };
    } else {
      next = {
        ...summary,
        status: "error",
        message: "浏览器下载已中断。重试会自动复用已完成的译文。",
      };
    }
    return queue.map((entry) => (entry === job ? next : entry));
  });
  if (completedJobId) await deleteArticle(completedJobId);
  if (url) await releaseBlobUrl(url);
  if (item?.url) await releaseExtraDownload(item.url);
}

async function recoverQueue() {
  await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  const initial = await getQueue();
  // Migrate any legacy v2.2.1 inline job.article payloads to separate storage keys.
  let migrated = false;
  for (const job of initial) {
    if (job.article && job.status !== "done") {
      await saveArticle(job.id, job.article);
      migrated = true;
    }
  }
  const queue = await editQueue((current) => {
    if (!migrated && !current.some((job) => GENERATING.has(job.status) || job.article)) return current;
    return current.map((job) => {
      const base = job.article
        ? {
            ...job,
            url: job.url || job.article.url || "",
            publishDate: job.publishDate || job.article.date || "",
          }
        : { ...job };
      delete base.article;
      return GENERATING.has(base.status) ? requeue(base) : base;
    });
  });

  // Release any stale extra blob records left across browser restarts.
  const staleExtras = (await chrome.storage.local.get(EXTRA_BLOBS))[EXTRA_BLOBS] || {};
  for (const url of Object.keys(staleExtras)) {
    const [found] = await chrome.downloads.search({ url });
    if (!found || found.state !== "in_progress") {
      await releaseExtraDownload(url);
    }
  }

  for (const job of queue.filter((entry) => entry.status === "download")) {
    const query = Number.isInteger(job.downloadId) ? { id: job.downloadId }
      : job.blobUrl ? { url: job.blobUrl } : null;
    const [item] = query ? await chrome.downloads.search(query) : [];
    if (item) {
      await setJob(job.id, "download", { downloadId: item.id });
      await settleDownload(item.id);
    } else {
      await editJob(job.id, requeue);
      await releaseBlobUrl(job.blobUrl);
    }
  }
}

function ready() {
  if (!recovery) {
    recovery = recoverQueue().catch((error) => {
      recovery = undefined;
      throw error;
    });
  }
  return recovery;
}

async function processJob(job) {
  let url;
  let downloadId;
  try {
    const article = await getArticle(job.id);
    if (!article) {
      await setJob(job.id, "error", { message: "找不到该任务缓存的正文，请重新加入队列。" });
      return;
    }
    const settings = await loadSettings();
    await setJob(job.id, "connect", { warnings: false, warningMessages: [], message: "" });
    const { chunks, extras, warnings, warningMessages } = await makePdf(job, article, settings);
    if (cancelledJobs.has(job.id)) {
      cancelledJobs.delete(job.id);
      return;
    }
    await setJob(job.id, "download", { warnings, warningMessages });
    url = await createBlobUrl(chunks, "application/pdf");
    await setJob(job.id, "download", { blobUrl: url });
    downloadId = await chrome.downloads.download({
      url,
      filename: safeFilename(job, "pdf"),
      conflictAction: "uniquify",
      saveAs: false,
    });
    // Trigger optional sidecar exports (Anki TSV, Markdown, LaTeX source) cleanly.
    for (const extra of extras) {
      const extraName = safeFilename(job, extra.ext);
      try {
        const extraUrl = await createBlobUrl(extra.chunks, extra.mime);
        await trackExtraBlob(extraUrl, extraName);
        await chrome.downloads.download({
          url: extraUrl,
          filename: extraName,
          conflictAction: "uniquify",
          saveAs: false,
        });
      } catch (err) {
        console.warn("Extra export download failed:", extra.kind, err);
      }
    }
  } catch (error) {
    if (error.message === "__CANCELLED__" || cancelledJobs.has(job.id)) {
      cancelledJobs.delete(job.id);
      await editQueue((queue) => queue.filter((entry) => entry.id !== job.id));
      await deleteArticle(job.id);
      await releaseBlobUrl(url);
      return;
    }
    await setJob(job.id, "error", { blobUrl: null, message: error.message || "生成失败，请重试。" });
    await releaseBlobUrl(url);
    return;
  }
  await setJob(job.id, "download", { downloadId });
  await settleDownload(downloadId);
}

chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  const fromThisExtension = item.byExtensionId === chrome.runtime.id &&
    item.url.startsWith("blob:" + chrome.runtime.getURL(""));
  if (!fromThisExtension) {
    suggest();
    return false;
  }
  Promise.all([getQueue(), lookupExtraFilename(item.url)]).then(([queue, extraName]) => {
    const job = queue.find((entry) => entry.status === "download" && entry.blobUrl === item.url);
    if (job) return { filename: safeFilename(job, "pdf"), conflictAction: "uniquify" };
    if (extraName) return { filename: extraName, conflictAction: "uniquify" };
    return undefined;
  }).then((target) => (target ? suggest(target) : suggest()), () => suggest());
  return true;
});

async function drainQueue() {
  wakeRequested = false;
  await ready();
  for (;;) {
    wakeRequested = false;
    const job = (await getQueue()).find((entry) => entry.status === "queued");
    if (!job) return;
    await processJob(job);
  }
}

function wake() {
  wakeRequested = true;
  if (pumping) return;
  pumping = true;
  drainQueue().catch(console.error).finally(() => {
    pumping = false;
    if (wakeRequested) wake();
  });
}

async function captureLead(tabId, { data, mime, png, crop, caption }) {
  if (data && mime) return { data, mime, caption };
  if (png) return { data: png, mime: "image/png", caption };
  const tab = await chrome.tabs.get(tabId);
  if (!tab.active || !crop) return;
  const screenshot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
  const [current] = await chrome.tabs.query({ active: true, windowId: tab.windowId });
  if (current?.id !== tabId) return;
  return withOffscreen(async () => {
    const open = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
    if (!open.length) {
      await chrome.offscreen.createDocument({
        url: "download.html",
        reasons: ["BLOBS"],
        justification: "Crop the visible article illustration for the reading PDF.",
      });
    }
    try {
      const reply = await chrome.runtime.sendMessage({
        target: "download", action: "crop", screenshot, crop,
      });
      if (reply?.data && reply?.mime) return { data: reply.data, mime: reply.mime, caption };
    } finally {
      if (!open.length) await chrome.offscreen.closeDocument().catch(() => {});
    }
  });
}

async function enqueueArticle(article, words, { dedupeUrl = true } = {}) {
  const id = crypto.randomUUID();
  const normalizedUrl = (article.url || "").split("#")[0];
  let duplicate;
  await saveArticle(id, article);
  try {
    await editQueue((queue) => {
      if (dedupeUrl && normalizedUrl) {
        duplicate = queue.find((job) => job.status !== "done" && (job.url || "").split("#")[0] === normalizedUrl);
        if (duplicate) return queue;
      }
      if (queue.filter((job) => job.status !== "done").length >= MAX_OPEN_JOBS) {
        throw new Error("队列已满。请等待生成完成，或取消/移除不再需要的任务。");
      }
      return [...queue, {
        id,
        status: "queued",
        title: article.title,
        publisher: article.publisher,
        words,
        url: article.url || "",
        publishDate: article.date || "",
        addedDate: todayLocal(),
      }];
    });
  } catch (error) {
    await deleteArticle(id);
    return { ok: false, message: /quota/i.test(error.message) ? "本地存储空间不足。" : error.message };
  }
  if (duplicate) {
    await deleteArticle(id);
    return {
      ok: true,
      id: duplicate.id,
      message: duplicate.status === "error" ? "这篇文章已有失败任务，可以点击「重试」。" : "这篇文章已在队列中。",
    };
  }
  wake();
  return { ok: true, id, message: dedupeUrl ? "已加入队列，可以关闭原文标签页。" : "已将粘贴的文章加入队列。" };
}

async function enqueue(tabId) {
  if (!Number.isInteger(tabId)) return { ok: false, message: "请打开英文文章所在的标签页。" };
  let injection;
  try {
    const frames = await chrome.scripting.executeScript({ target: { tabId }, func: extractArticle });
    injection = frames?.[0];
  } catch (error) {
    const detail = error?.message ? "（" + String(error.message).slice(0, 100) + "）" : "";
    return { ok: false, message: "浏览器无法读取这个标签页" + detail + "。请打开英文网页文章，或点击右上角「粘贴文本」。" };
  }
  const result = injection?.result;
  if (!result?.ok) {
    const err = injection?.error;
    const errText = err ? (typeof err === "string" ? err : err.message || String(err)) : "";
    const detail = result?.message || (errText ? "读取文章失败（" + errText.slice(0, 140) + "）" : "");
    return { ok: false, message: detail || "未能读取文章（页面脚本未返回结果，请刷新当前页后重试，或点右上角「粘贴文本」）。" };
  }
  const { article, words, lead } = result;
  if (lead) {
    const figure = await captureLead(tabId, lead).catch(() => undefined);
    if (figure) article.figure = figure;
  }
  return enqueueArticle(article, words, { dedupeUrl: true });
}

export function parsePastedText(rawTitle, rawText, rawPublisher = "") {
  const clean = (s) => String(s || "").replace(/\s+/gu, " ").trim();
  const countWords = (s) => s.match(/[A-Za-z0-9]+(?:[’'-][A-Za-z0-9]+)*/g)?.length || 0;
  const paragraphs = String(rawText || "").replace(/\r\n?/g, "\n").split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean);
  let title = clean(rawTitle).slice(0, 500);
  const blocks = [];
  let words = 0;
  for (const chunk of paragraphs) {
    if (chunk.startsWith("# ") && !title) {
      title = clean(chunk.slice(2)).slice(0, 500);
      continue;
    }
    if (/^#{2,6}\s+/.test(chunk)) {
      const heading = clean(chunk.replace(/^#{2,6}\s+/, ""));
      if (heading) blocks.push({ type: "heading", text: heading });
      continue;
    }
    const lines = chunk.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.every((l) => l.startsWith(">"))) {
      const text = clean(lines.map((l) => l.replace(/^>\s?/, "")).join(" "));
      if (text) {
        blocks.push({ type: "quote", text, keepSeparate: true });
        words += countWords(text);
      }
      continue;
    }
    if (lines.every((l) => /^(?:[-*•]|\d+[.)])\s+/.test(l))) {
      for (const line of lines) {
        const match = line.match(/^([-*•]|\d+[.)])\s+(.*)$/);
        if (!match) continue;
        const bullet = /^[-*•]$/.test(match[1]) ? "•" : match[1].replace(")", ".");
        const text = clean(match[2]);
        if (text) {
          blocks.push({ type: "list_item", text, bullet, keepSeparate: true });
          words += countWords(text);
        }
      }
      continue;
    }
    const text = clean(lines.join(" "));
    if (text) {
      blocks.push({ type: "paragraph", text });
      words += countWords(text);
    }
  }
  if (!title && blocks.length && blocks[0].type === "paragraph" && countWords(blocks[0].text) <= 18) {
    const first = blocks.shift();
    title = first.text;
    words -= countWords(first.text);
  }
  if (!title) title = "英文精读文章";
  return {
    article: {
      manual: true,
      title,
      deck: "",
      publisher: clean(rawPublisher).slice(0, 72) || "粘贴文章",
      section: "",
      date: todayLocal(),
      url: "",
      blocks,
    },
    words,
  };
}

async function enqueuePaste(message) {
  const { article, words } = parsePastedText(message.title, message.text, message.publisher);
  if (words < 60) {
    return { ok: false, message: "正文英文词数不足 60 词，请粘贴更完整的英文段落。" };
  }
  return enqueueArticle(article, words, { dedupeUrl: false });
}

async function uiRequest(message) {
  if (message.type === "check") {
    try {
      const settings = message.settings ? normalizeSettings(message.settings) : await loadSettings();
      return await chrome.runtime.sendNativeMessage(HOST, { action: "check", settings });
    } catch (error) {
      return { ok: false, message: hostError(error.message) };
    }
  }
  await ready();
  if (message.type === "status") {
    wake();
    return { ok: true, queue: await getQueue() };
  }
  if (message.type === "generate") return enqueue(message.tabId);
  if (message.type === "paste") return enqueuePaste(message);
  if (message.type === "retry") {
    await editJob(message.id, (job) => (job.status === "error" ? requeue(job) : job));
    wake();
    return { ok: true };
  }
  if (message.type === "retryAll") {
    await editQueue((queue) => queue.map((job) => (job.status === "error" ? requeue(job) : job)));
    wake();
    return { ok: true };
  }
  if (message.type === "cancel") {
    const queue = await getQueue();
    const job = queue.find((entry) => entry.id === message.id);
    if (!job) return { ok: true };
    if (job.status === "queued") {
      await editQueue((current) => current.filter((entry) => entry.id !== message.id));
      await deleteArticle(message.id);
      return { ok: true, message: "已取消该任务。" };
    }
    if (GENERATING.has(job.status) && activeJobId === message.id && activePort) {
      cancelledJobs.add(message.id);
      try { activePort.disconnect(); } catch { /* Already closed. */ }
      await editQueue((current) => current.filter((entry) => entry.id !== message.id));
      await deleteArticle(message.id);
      return { ok: true, message: "已中止当前任务。" };
    }
    return { ok: false, message: "当前任务已在下载收尾，无法取消。" };
  }
  if (message.type === "remove") {
    await editQueue((queue) => queue.filter((job) =>
      job.id !== message.id || !["error", "done"].includes(job.status)));
    await deleteArticle(message.id);
    return { ok: true };
  }
  if (message.type === "clearDone") {
    await editQueue((queue) => queue.filter((job) => job.status !== "done"));
    return { ok: true };
  }
  return { ok: false, message: "请求无效。" };
}

chrome.downloads.onChanged.addListener(({ id, state }) => {
  if (state?.current === "complete" || state?.current === "interrupted") {
    ready().then(() => settleDownload(id, state.current)).catch(console.error);
  }
});
chrome.runtime.onStartup.addListener(wake);
chrome.runtime.onInstalled.addListener(wake);
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (!TRUSTED_PAGES.has((sender.url || "").split(/[?#]/)[0]) || sender.id !== chrome.runtime.id || !message?.type) return false;
  uiRequest(message).then(reply).catch(() => reply({ ok: false, message: "无法更新生成队列，请重试。" }));
  return true;
});
