import { extractArticle } from "./extract.js";
import { parsePastedText, safeBaseName, safeFilename, todayLocal } from "./paste.js";
import {
  GENERATING,
  MAX_OPEN_JOBS,
  deleteArticle,
  editJob,
  editQueue,
  getArticle,
  getExtraBlobs,
  getQueue,
  lookupExtraFilename,
  popExtraBlob,
  requeue,
  saveArticle,
  setJob,
  trackExtraBlob,
} from "./queue-store.js";
import { loadSettings, normalizeSettings } from "./settings.js";

export { parsePastedText, safeBaseName, safeFilename, todayLocal };

const HOST = "com.foreign_press.reading_pdf";
const TRUSTED_PAGES = new Set([
  chrome.runtime.getURL("popup.html"),
  chrome.runtime.getURL("options.html"),
]);

// Explicit Discriminated-Union queue runner state machine + monotonic generationId guard:
//   { phase: "idle" }
// | { phase: "draining", wakePending: boolean, run: null | { jobId: string, genId: number, port: object | null, cancelled: boolean } }
let runner = { phase: "idle" };
let nextGenId = 0;
let offscreenOperations = Promise.resolve();
let recovery;

function isActiveRun(jobId, genId) {
  return (
    runner.phase === "draining" &&
    runner.run !== null &&
    runner.run.jobId === jobId &&
    runner.run.genId === genId &&
    !runner.run.cancelled
  );
}

export function getRunnerSnapshot() {
  if (runner.phase === "idle") {
    return { phase: "idle", genId: nextGenId, run: null };
  }
  return {
    phase: "draining",
    wakePending: runner.wakePending,
    genId: nextGenId,
    run: runner.run
      ? { jobId: runner.run.jobId, genId: runner.run.genId, cancelled: runner.run.cancelled }
      : null,
  };
}

function hostError(details = "") {
  if (/not found|access.*forbidden|not allowed|failed to start|does not exist/i.test(details)) {
    return "浏览器未连接本机助手。请先运行安装包里的 setup-win.cmd。";
  }
  return "本机助手已断开。可以重试，或重新运行 setup-win.cmd 检查连接。";
}

function makePdf(job, article, settings, run) {
  return new Promise((resolve, reject) => {
    if (!isActiveRun(job.id, run.genId)) {
      reject(new Error("__CANCELLED__"));
      return;
    }
    const connection = chrome.runtime.connectNative(HOST);
    run.port = connection;
    const chunks = [];
    const extras = new Map();
    let settled = false;

    function finish(error, value) {
      if (settled) return;
      settled = true;
      if (run.port === connection) {
        run.port = null;
      }
      try { connection.disconnect(); } catch { /* Port may already be closed. */ }
      if (error) reject(new Error(error));
      else resolve(value);
    }

    connection.onDisconnect.addListener(() => {
      const message = chrome.runtime.lastError?.message || "";
      if (run.port === connection) {
        run.port = null;
      }
      if (!settled) {
        settled = true;
        const cancelled = run.cancelled || !isActiveRun(job.id, run.genId);
        reject(new Error(cancelled ? "__CANCELLED__" : hostError(message)));
      }
    });

    connection.onMessage.addListener((message) => {
      if (settled || !isActiveRun(job.id, run.genId)) return;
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

async function releaseExtraDownload(downloadUrl) {
  if (await popExtraBlob(downloadUrl)) {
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

  const staleExtras = await getExtraBlobs();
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

async function processJob(job, run) {
  let url;
  let downloadId;
  try {
    const article = await getArticle(job.id);
    if (!isActiveRun(job.id, run.genId)) return;
    if (!article) {
      await setJob(job.id, "error", { message: "找不到该任务缓存的正文，请重新加入队列。" });
      return;
    }
    const settings = await loadSettings();
    if (!isActiveRun(job.id, run.genId)) return;
    await setJob(job.id, "connect", { warnings: false, warningMessages: [], message: "" });
    const { chunks, extras, warnings, warningMessages } = await makePdf(job, article, settings, run);
    if (!isActiveRun(job.id, run.genId)) return;
    await setJob(job.id, "download", { warnings, warningMessages });
    url = await createBlobUrl(chunks, "application/pdf");
    if (!isActiveRun(job.id, run.genId)) {
      await releaseBlobUrl(url);
      return;
    }
    await setJob(job.id, "download", { blobUrl: url });
    downloadId = await chrome.downloads.download({
      url,
      filename: safeFilename(job, "pdf"),
      conflictAction: "uniquify",
      saveAs: false,
    });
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
    if (error.message === "__CANCELLED__" || run.cancelled || !isActiveRun(job.id, run.genId)) {
      await releaseBlobUrl(url);
      return;
    }
    await setJob(job.id, "error", { blobUrl: null, message: error.message || "生成失败，请重试。" });
    await releaseBlobUrl(url);
    return;
  } finally {
    if (runner.phase === "draining" && runner.run?.genId === run.genId) {
      runner.run = null;
    }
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
  await ready();
  while (runner.phase === "draining") {
    runner.wakePending = false;
    const job = (await getQueue()).find((entry) => entry.status === "queued");
    if (!job) return;
    const run = { jobId: job.id, genId: ++nextGenId, port: null, cancelled: false };
    runner.run = run;
    await processJob(job, run);
  }
}

export function wake() {
  if (runner.phase === "draining") {
    runner.wakePending = true;
    return;
  }
  runner = { phase: "draining", wakePending: false, run: null };
  drainQueue().catch(console.error).finally(() => {
    const rerun = runner.phase === "draining" && runner.wakePending;
    runner = { phase: "idle" };
    if (rerun) wake();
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

async function enqueuePaste(message) {
  const { article, words } = parsePastedText(message.title, message.text, message.publisher);
  if (words < 60) {
    return { ok: false, message: "正文英文词数不足 60 词，请粘贴更完整的英文段落。" };
  }
  return enqueueArticle(article, words, { dedupeUrl: false });
}

export async function uiRequest(message) {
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
    const activeRun = runner.phase === "draining" ? runner.run : null;
    if (GENERATING.has(job.status) && activeRun && activeRun.jobId === message.id && !activeRun.cancelled) {
      activeRun.cancelled = true;
      const port = activeRun.port;
      activeRun.port = null;
      try { port?.disconnect(); } catch { /* Already closed. */ }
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
