import { extractArticle } from "./extract.js";

const HOST = "com.foreign_press.reading_pdf";
const POPUP = chrome.runtime.getURL("popup.html");
const QUEUE = "readingPdfQueue";
const GENERATING = new Set(["connect", "enrich", "layout", "compile"]);
const MAX_OPEN_JOBS = 32;
const MAX_HISTORY = 12;
let writes = Promise.resolve();
let offscreenOperations = Promise.resolve();
let recovery;
let pumping = false;
let wakeRequested = false;

async function getQueue() {
  return (await chrome.storage.local.get(QUEUE))[QUEUE] || [];
}

function editQueue(edit) {
  const change = writes.catch(() => {}).then(async () => {
    const current = await getQueue();
    const edited = edit(current);
    if (edited === current) return current;
    const history = edited.filter((job) => job.status === "done").slice(-MAX_HISTORY);
    const next = edited.filter((job) => job.status !== "done" || history.includes(job));
    await chrome.storage.local.set({ [QUEUE]: next });
    const open = next.filter((job) => job.status !== "done" && job.status !== "error").length;
    await Promise.allSettled([
      chrome.action.setBadgeText({ text: open ? String(open) : "" }),
      chrome.action.setBadgeBackgroundColor({ color: "#34546a" }),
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
    return next === current ? queue : queue.map((job) => job === current ? next : job);
  });
}

function setJob(id, status, fields = {}) {
  return editJob(id, (job) => ({ ...job, status, ...fields }));
}

function requeue(job) {
  return {
    id: job.id, title: job.title, publisher: job.publisher, words: job.words,
    article: job.article, addedDate: job.addedDate, status: "queued",
  };
}

function hostError(details) {
  if (/not found|access.*forbidden|not allowed|failed to start|does not exist/i.test(details)) {
    return "Chrome 未连接本机助手。请先运行安装包里的 setup-win.cmd。";
  }
  return "本机助手已断开。可以重试，或重新运行 setup-win.cmd 检查连接。";
}

function makePdf(job) {
  return new Promise((resolve, reject) => {
    const connection = chrome.runtime.connectNative(HOST);
    const chunks = [];
    let settled = false;
    function finish(error, value) {
      if (settled) return;
      settled = true;
      try { connection.disconnect(); } catch { /* Chrome may already have closed the port. */ }
      if (error) reject(new Error(error));
      else resolve(value);
    }
    connection.onDisconnect.addListener(() => {
      const message = chrome.runtime.lastError?.message || "";
      if (!settled) {
        settled = true;
        reject(new Error(hostError(message)));
      }
    });
    connection.onMessage.addListener((message) => {
      if (settled) return;
      if (message.type === "stage" && GENERATING.has(message.stage)) {
        const { part, total, attempt, completed, reused, retrying, resources, review } = message;
        const fields = {};
        if (message.stage === "enrich") {
          Object.assign(fields, { part, total, attempt, completed: completed ?? Math.max(0, (part || 1) - 1), reused, retrying });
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
      } else if (message.type === "complete") {
        if (message.parts !== chunks.length || chunks.length === 0) {
          finish("PDF 传输不完整。请重试。");
          return;
        }
        finish(null, { chunks, warnings: Boolean(message.warnings) });
      } else if (message.type === "error") {
        finish(message.message || "本机助手未能生成 PDF。");
      }
    });
    try {
      connection.postMessage({ action: "generate", article: job.article });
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

function safeFilename(job) {
  const { title, article, addedDate } = job;
  const publishDate = article.date || "";
  const parsed = new Date(publishDate + "T00:00:00Z");
  const dated = /^\d{4}-\d{2}-\d{2}$/.test(publishDate) && Number.isFinite(parsed.valueOf()) &&
    parsed.toISOString().slice(0, 10) === publishDate;
  const stamp = (dated ? publishDate : addedDate || todayLocal()).replaceAll("-", "");
  const cleaned = title.replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ").replace(/^[.\s]+|[.\s]+$/g, "");
  const short = Array.from(cleaned).slice(0, 72).join("").replace(/[.\s]+$/g, "");
  return "外刊精读/" + stamp + " " + (short || "外刊精读讲义") + ".pdf";
}

function withOffscreen(operation) {
  const task = offscreenOperations.catch(() => {}).then(operation);
  offscreenOperations = task;
  return task;
}

function createPdfUrl(chunks) {
  return withOffscreen(async () => {
    const open = await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] });
    if (!open.length) {
      await chrome.offscreen.createDocument({
        url: "download.html",
        reasons: ["BLOBS"],
        justification: "Create a temporary Blob URL for the generated PDF.",
      });
    }
    try {
      const reply = await chrome.runtime.sendMessage({ target: "download", action: "create", chunks });
      if (!reply?.url?.startsWith("blob:" + chrome.runtime.getURL(""))) {
        throw new Error("无法创建 PDF 下载。请重试。");
      }
      return reply.url;
    } catch (error) {
      if (!open.length) await chrome.offscreen.closeDocument().catch(() => {});
      throw error;
    }
  });
}

function releasePdfUrl(url) {
  if (!url) return Promise.resolve();
  return withOffscreen(async () => {
    const reply = await chrome.runtime.sendMessage({ target: "download", action: "release", url }).catch(() => null);
    if (reply?.empty) await chrome.offscreen.closeDocument().catch(() => {});
  });
}

async function settleDownload(id, terminalState) {
  let item;
  if (!terminalState) {
    [item] = await chrome.downloads.search({ id });
    terminalState = item?.state;
  }
  if (terminalState !== "complete" && terminalState !== "interrupted") return;

  const toTerminalJob = (job) => terminalState === "complete"
    ? { id: job.id, title: job.title, publisher: job.publisher, words: job.words,
        status: "done", downloadId: id, warnings: job.warnings }
    : { id: job.id, title: job.title, publisher: job.publisher, words: job.words,
        addedDate: job.addedDate, warnings: job.warnings, article: job.article,
        status: "error", message: "Chrome 下载已中断。重试可复用已完成的译文。" };

  let url;
  let matched = false;
  await editQueue((queue) => {
    const job = queue.find((entry) => entry.status === "download" && entry.downloadId === id);
    if (!job) return queue;
    matched = true;
    url = job.blobUrl;
    return queue.map((entry) => entry === job ? toTerminalJob(job) : entry);
  });
  if (!matched) {
    if (!item) [item] = await chrome.downloads.search({ id });
    if (item?.url) {
      await editQueue((queue) => {
        const job = queue.find((entry) =>
          entry.status === "download" && !Number.isInteger(entry.downloadId) && entry.blobUrl === item.url);
        if (!job) return queue;
        matched = true;
        url = job.blobUrl;
        return queue.map((entry) => entry === job ? toTerminalJob(job) : entry);
      });
    }
  }
  await releasePdfUrl(url);
}

async function recoverQueue() {
  await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  const queue = await editQueue((current) => current.some((job) => GENERATING.has(job.status))
    ? current.map((job) => GENERATING.has(job.status) ? requeue(job) : job) : current);
  for (const job of queue.filter((entry) => entry.status === "download")) {
    const query = Number.isInteger(job.downloadId) ? { id: job.downloadId }
      : job.blobUrl ? { url: job.blobUrl } : null;
    const items = query ? await chrome.downloads.search(query) : [];
    const item = items.find((entry) => !entry.byExtensionId || entry.byExtensionId === chrome.runtime.id) || items[0];
    if (item) {
      await editJob(job.id, (current) =>
        current.status === "download" ? { ...current, downloadId: item.id } : current);
      const knownTerminal = item.state === "complete" || item.state === "interrupted" ? item.state : undefined;
      await settleDownload(item.id, knownTerminal);
    } else {
      await editJob(job.id, (current) => current.status === "download" ? requeue(current) : current);
      await releasePdfUrl(job.blobUrl);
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
    await setJob(job.id, "connect");
    const { chunks, warnings } = await makePdf(job);
    await setJob(job.id, "download", { warnings });
    url = await createPdfUrl(chunks);
    await setJob(job.id, "download", { blobUrl: url });
    downloadId = await chrome.downloads.download({
      url, filename: safeFilename(job), conflictAction: "uniquify", saveAs: false,
    });
  } catch (error) {
    await setJob(job.id, "error", { blobUrl: null, message: error.message || "生成失败，请重试。" });
    await releasePdfUrl(url);
    return;
  }
  await editJob(job.id, (current) =>
    current.status === "download" ? { ...current, downloadId } : current);
  await settleDownload(downloadId);
}

chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  const fromThisExtension = item.byExtensionId === chrome.runtime.id &&
    item.url.startsWith("blob:" + chrome.runtime.getURL(""));
  if (!fromThisExtension) {
    suggest();
    return false;
  }
  getQueue().then((queue) => {
    const job = queue.find((entry) => entry.status === "download" && entry.blobUrl === item.url);
    return job ? { filename: safeFilename(job), conflictAction: "uniquify" } : undefined;
  }).then((target) => target ? suggest(target) : suggest(), () => suggest());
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

async function captureLead(tabId, { png, crop, caption }) {
  if (png) return { png, caption };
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
      if (reply?.png) return { png: reply.png, caption };
    } finally {
      if (!open.length) await chrome.offscreen.closeDocument().catch(() => {});
    }
  });
}

async function enqueue(tabId) {
  if (!Number.isInteger(tabId)) return { ok: false, message: "请打开英文文章所在的标签页。" };
  let result;
  try {
    [{ result }] = await chrome.scripting.executeScript({ target: { tabId }, func: extractArticle });
  } catch {
    return { ok: false, message: "Chrome 无法读取这个标签页。请打开一篇英文网页文章后重试。" };
  }
  if (!result?.ok) return { ok: false, message: result?.message || "未能读取文章。" };
  const { article, words, lead } = result;
  if (lead) {
    const figure = await captureLead(tabId, lead).catch(() => undefined);
    if (figure) article.figure = figure;
  }
  const id = crypto.randomUUID();
  let duplicate;
  try {
    await editQueue((queue) => {
      duplicate = queue.find((job) => job.article?.url.split("#")[0] === article.url.split("#")[0]);
      if (duplicate) return queue;
      if (queue.filter((job) => job.status !== "done").length >= MAX_OPEN_JOBS) {
        throw new Error("队列已满。请等待生成完成，或移除不再需要的失败任务。");
      }
      return [...queue, {
        id, status: "queued", article, title: article.title, publisher: article.publisher, words,
        addedDate: todayLocal(),
      }];
    });
  } catch (error) {
    return { ok: false, message: /quota/i.test(error.message) ? "队列存储空间不足。" : error.message };
  }
  wake();
  return duplicate
    ? { ok: true, id: duplicate.id, message: duplicate.status === "error" ? "这篇文章已有失败任务，可以点击「重试」。" : "这篇文章已在队列中。" }
    : { ok: true, id, message: "已加入队列，可以关闭原文标签页。" };
}

async function popupRequest(message) {
  if (message.type === "check") {
    try {
      return await chrome.runtime.sendNativeMessage(HOST, { action: "check" });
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
  if (message.type === "retry") {
    await editJob(message.id, (job) => job.status === "error" ? requeue(job) : job);
    wake();
    return { ok: true };
  }
  if (message.type === "remove") {
    await editQueue((queue) => queue.filter((job) =>
      job.id !== message.id || !["error", "done"].includes(job.status)));
    return { ok: true };
  }
  return { ok: false, message: "请求无效。" };
}

chrome.downloads.onChanged.addListener(({ id, state }) => {
  if (state?.current === "complete" || state?.current === "interrupted") {
    ready()
      .then(() => settleDownload(id, state.current))
      .then(() => getQueue())
      .then((queue) => {
        if (queue.some((job) => job.status === "queued")) wake();
      })
      .catch(console.error);
  }
});
chrome.runtime.onStartup.addListener(wake);
chrome.runtime.onInstalled.addListener(wake);
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.url !== POPUP || sender.id !== chrome.runtime.id || !message?.type) return false;
  popupRequest(message).then(reply).catch(() => reply({ ok: false, message: "无法更新生成队列，请重试。" }));
  return true;
});
