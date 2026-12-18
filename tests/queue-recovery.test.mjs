import assert from "node:assert/strict";
import test from "node:test";

const EXTENSION_ID = "testextensionid00000000000000000";
const EXTENSION_ORIGIN = `chrome-extension://${EXTENSION_ID}/`;
const POPUP_URL = `${EXTENSION_ORIGIN}popup.html`;
const QUEUE_KEY = "readingPdfQueue";

let workerInstanceSeq = 0;

function makeEvent() {
  const listeners = new Set();
  return {
    addListener(fn) {
      listeners.add(fn);
    },
    removeListener(fn) {
      listeners.delete(fn);
    },
    emit(...args) {
      return [...listeners].map((fn) => fn(...args));
    },
  };
}

function createChromeEnvironment({ initialQueue = [], initialDownloads = [] } = {}) {
  const storageData = {
    [QUEUE_KEY]: structuredClone(initialQueue),
  };
  const downloads = initialDownloads.map((item) => ({
    byExtensionId: EXTENSION_ID,
    ...structuredClone(item),
  }));
  let nextDownloadId = downloads.reduce((max, item) => Math.max(max, item.id || 0), 0) + 1;
  let nextBlobSeq = 1;
  let offscreenOpen = false;
  const activeBlobs = new Set();
  let badgeText = "";

  const stats = {
    nativeConnectCalls: 0,
    downloadCalls: 0,
    releasedUrls: [],
  };

  let nativeHandler = (msg, port) => {
    if (msg.action === "generate") {
      queueMicrotask(() => {
        port.emitMessage({ type: "stage", stage: "enrich", part: 1, total: 1, completed: 0 });
        port.emitMessage({ type: "stage", stage: "compile", resources: false, review: false });
        port.emitMessage({ type: "chunk", index: 0, data: "JVBERi0xLjQK" });
        port.emitMessage({ type: "complete", parts: 1, warnings: false });
      });
    }
  };

  let downloadBehavior = (item, fireChanged) => {
    item.state = "complete";
    queueMicrotask(() => fireChanged(item.id, "complete"));
  };

  let currentEvents = null;

  function mountWorkerChrome() {
    const events = {
      onStartup: makeEvent(),
      onInstalled: makeEvent(),
      onMessage: makeEvent(),
      onDownloadChanged: makeEvent(),
      onDeterminingFilename: makeEvent(),
    };
    currentEvents = events;

    const chromeMock = {
      runtime: {
        id: EXTENSION_ID,
        lastError: null,
        getURL(rel = "") {
          return `${EXTENSION_ORIGIN}${rel.replace(/^\//, "")}`;
        },
        onStartup: events.onStartup,
        onInstalled: events.onInstalled,
        onMessage: events.onMessage,
        async getContexts({ contextTypes } = {}) {
          if (contextTypes?.includes("OFFSCREEN_DOCUMENT") && offscreenOpen) {
            return [{ contextType: "OFFSCREEN_DOCUMENT" }];
          }
          return [];
        },
        async sendMessage(msg) {
          if (msg?.target === "download" && msg.action === "create") {
            const url = `blob:${EXTENSION_ORIGIN}generated-${nextBlobSeq++}`;
            activeBlobs.add(url);
            return { url };
          }
          if (msg?.target === "download" && msg.action === "release") {
            activeBlobs.delete(msg.url);
            stats.releasedUrls.push(msg.url);
            return { empty: activeBlobs.size === 0 };
          }
          return null;
        },
        connectNative() {
          stats.nativeConnectCalls++;
          const onMessage = makeEvent();
          const onDisconnect = makeEvent();
          let disconnected = false;
          const port = {
            onMessage,
            onDisconnect,
            postMessage(payload) {
              if (disconnected) throw new Error("Port disconnected");
              nativeHandler(payload, {
                emitMessage: (m) => {
                  if (!disconnected) onMessage.emit(m);
                },
                emitDisconnect: (errMsg = "") => {
                  if (disconnected) return;
                  disconnected = true;
                  chromeMock.runtime.lastError = errMsg ? { message: errMsg } : null;
                  onDisconnect.emit();
                  chromeMock.runtime.lastError = null;
                },
              });
            },
            disconnect() {
              disconnected = true;
            },
          };
          return port;
        },
        async sendNativeMessage() {
          return { ok: true };
        },
      },
      storage: {
        local: {
          async setAccessLevel() {},
          async get(key) {
            if (typeof key === "string") {
              return { [key]: structuredClone(storageData[key]) };
            }
            return structuredClone(storageData);
          },
          async set(patch) {
            for (const [k, v] of Object.entries(patch)) {
              storageData[k] = structuredClone(v);
            }
          },
        },
      },
      action: {
        async setBadgeText({ text }) {
          badgeText = text;
        },
        async setBadgeBackgroundColor() {},
      },
      offscreen: {
        async createDocument() {
          offscreenOpen = true;
        },
        async closeDocument() {
          offscreenOpen = false;
        },
      },
      downloads: {
        onDeterminingFilename: events.onDeterminingFilename,
        onChanged: events.onDownloadChanged,
        async search(query = {}) {
          return downloads
            .filter((item) => {
              if (query.id !== undefined && item.id !== query.id) return false;
              if (query.url !== undefined && item.url !== query.url) return false;
              return true;
            })
            .map((item) => structuredClone(item));
        },
        async download(options) {
          stats.downloadCalls++;
          const item = {
            id: nextDownloadId++,
            url: options.url,
            filename: options.filename,
            state: "in_progress",
            byExtensionId: EXTENSION_ID,
          };
          downloads.push(item);
          downloadBehavior(item, (id, state) => {
            events.onDownloadChanged.emit({ id, state: { current: state } });
          });
          return item.id;
        },
      },
      tabs: {},
      scripting: {},
    };

    globalThis.chrome = chromeMock;
    return events;
  }

  async function bootServiceWorker() {
    const events = mountWorkerChrome();
    const id = ++workerInstanceSeq;
    await import(`../extension/background.js?worker=${id}`);
    return {
      startup() {
        events.onStartup.emit();
      },
      emitDownloadChanged(downloadId, current) {
        const found = downloads.find((d) => d.id === downloadId);
        if (found) found.state = current;
        events.onDownloadChanged.emit({ id: downloadId, state: { current } });
      },
      sendPopupMessage(message) {
        return new Promise((resolve) => {
          events.onMessage.emit(message, { url: POPUP_URL, id: EXTENSION_ID }, resolve);
        });
      },
    };
  }

  return {
    bootServiceWorker,
    stats,
    getQueueSnapshot: () => structuredClone(storageData[QUEUE_KEY] || []),
    getDownloads: () => structuredClone(downloads),
    getBadgeText: () => badgeText,
    isOffscreenOpen: () => offscreenOpen,
    setNativeHandler(fn) {
      nativeHandler = fn;
    },
    setDownloadBehavior(fn) {
      downloadBehavior = fn;
    },
    get currentEvents() {
      return currentEvents;
    },
  };
}

function makeSampleArticle(slug = "sample") {
  return {
    url: `https://www.ft.com/content/${slug}`,
    title: `The Future of Monetary Policy (${slug})`,
    publisher: "Financial Times",
    date: "2026-12-18",
    paragraphs: ["Central banks face a delicate balancing act."],
  };
}

async function waitForCondition(predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("Timed out waiting for queue condition");
}

test("1. Restart while generating: resets mid-generation task to queued and completes once without duplicate downloads or leftover tasks", async () => {
  const article = makeSampleArticle("generating-restart");
  const env = createChromeEnvironment({
    initialQueue: [
      {
        id: "job-gen-1",
        title: article.title,
        publisher: article.publisher,
        words: 680,
        article,
        addedDate: "2026-12-18",
        status: "enrich",
        part: 2,
        total: 4,
        attempt: 1,
        completed: 1,
        reused: true,
      },
    ],
  });

  const worker = await env.bootServiceWorker();
  worker.startup();

  await waitForCondition(() => {
    const q = env.getQueueSnapshot();
    return q.length === 1 && q[0].status === "done";
  });

  const [finalJob] = env.getQueueSnapshot();
  assert.equal(finalJob.id, "job-gen-1");
  assert.equal(finalJob.status, "done");
  assert.equal(finalJob.downloadId, 1);
  // Stale generating & heavy article fields must not remain on completed history record.
  assert.equal(finalJob.part, undefined);
  assert.equal(finalJob.completed, undefined);
  assert.equal(finalJob.article, undefined);
  assert.equal(finalJob.blobUrl, undefined);

  // Must regenerate once and trigger Chrome download once (no duplicate download, no leftover open badge).
  assert.equal(env.stats.nativeConnectCalls, 1);
  assert.equal(env.stats.downloadCalls, 1);
  assert.equal(env.getDownloads().length, 1);
  assert.equal(env.getBadgeText(), "");
  assert.equal(env.isOffscreenOpen(), false);
});

test("2. Download completed before state persisted: settles existing download to done without regenerating or duplicate download", async () => {
  const article = makeSampleArticle("completed-before-persist");
  const persistedBlobUrl = `blob:${EXTENSION_ORIGIN}pre-restart-blob-1`;

  // Simulate crash right after chrome.downloads.download() completed in Chrome,
  // BEFORE downloadId or done status was written back to chrome.storage.local.
  const env = createChromeEnvironment({
    initialQueue: [
      {
        id: "job-dl-persisted-gap",
        title: article.title,
        publisher: article.publisher,
        words: 920,
        article,
        addedDate: "2026-12-18",
        status: "download",
        warnings: true,
        blobUrl: persistedBlobUrl,
      },
    ],
    initialDownloads: [
      {
        id: 77,
        url: persistedBlobUrl,
        filename: "外刊精读/20261218 The Future of Monetary Policy (completed-before-persist).pdf",
        state: "complete",
      },
    ],
  });

  const worker = await env.bootServiceWorker();
  worker.startup();
  const statusReply = await worker.sendPopupMessage({ type: "status" });
  assert.equal(statusReply.ok, true);

  await waitForCondition(() => {
    const q = env.getQueueSnapshot();
    return q.length === 1 && q[0].status === "done";
  });

  const [finalJob] = env.getQueueSnapshot();
  assert.equal(finalJob.id, "job-dl-persisted-gap");
  assert.equal(finalJob.status, "done");
  assert.equal(finalJob.downloadId, 77);
  assert.equal(finalJob.warnings, true);
  assert.equal(finalJob.article, undefined);
  assert.equal(finalJob.blobUrl, undefined);

  // Critical assertions: zero native regeneration and zero duplicate downloads!
  assert.equal(env.stats.nativeConnectCalls, 0);
  assert.equal(env.stats.downloadCalls, 0);
  assert.equal(env.getDownloads().length, 1);
  assert.deepEqual(env.stats.releasedUrls, [persistedBlobUrl]);
  assert.equal(env.getBadgeText(), "");

  // Also verify live synchronous onChanged firing before downloadId persistence does not revert done -> download.
  const articleLive = makeSampleArticle("sync-onchanged");
  const envLive = createChromeEnvironment({
    initialQueue: [
      {
        id: "job-live-fast-dl",
        title: articleLive.title,
        publisher: articleLive.publisher,
        words: 500,
        article: articleLive,
        addedDate: "2026-12-18",
        status: "queued",
      },
    ],
  });
  // Fire onChanged synchronously inside chrome.downloads.download() BEFORE download() even resolves!
  envLive.setDownloadBehavior((item, fireChanged) => {
    item.state = "complete";
    fireChanged(item.id, "complete");
  });
  const liveWorker = await envLive.bootServiceWorker();
  liveWorker.startup();

  await waitForCondition(() => {
    const q = envLive.getQueueSnapshot();
    return q.length === 1 && q[0].status === "done";
  });
  assert.equal(envLive.stats.downloadCalls, 1);
  assert.equal(envLive.getQueueSnapshot()[0].downloadId, 1);
});

test("3. Interrupted download retry: marks interrupted download as retryable error, preserves article, and completes cleanly on retry without duplicate downloads", async () => {
  const article = makeSampleArticle("interrupted-retry");
  const interruptedBlobUrl = `blob:${EXTENSION_ORIGIN}interrupted-blob-1`;

  const env = createChromeEnvironment({
    initialQueue: [
      {
        id: "job-dl-interrupted",
        title: article.title,
        publisher: article.publisher,
        words: 840,
        article,
        addedDate: "2026-12-18",
        status: "download",
        warnings: false,
        blobUrl: interruptedBlobUrl,
        downloadId: 51,
      },
    ],
    initialDownloads: [
      {
        id: 51,
        url: interruptedBlobUrl,
        filename: "外刊精读/20261218 The Future of Monetary Policy (interrupted-retry).pdf",
        state: "interrupted",
      },
    ],
  });

  const worker = await env.bootServiceWorker();
  worker.startup();

  // 1. Recovery settles the interrupted download to an explicit error while retaining article payload for retry.
  await waitForCondition(() => {
    const q = env.getQueueSnapshot();
    return q.length === 1 && q[0].status === "error";
  });

  const [errJob] = env.getQueueSnapshot();
  assert.equal(errJob.status, "error");
  assert.match(errJob.message, /下载已中断/);
  assert.deepEqual(errJob.article, article);
  assert.equal(errJob.blobUrl, undefined);
  assert.equal(errJob.downloadId, undefined);
  assert.equal(env.stats.downloadCalls, 0);

  // 2. User triggers retry -> job requeues, generates once, downloads once, and settles to done with no leftover open jobs.
  const retryReply = await worker.sendPopupMessage({ type: "retry", id: "job-dl-interrupted" });
  assert.equal(retryReply.ok, true);

  await waitForCondition(() => {
    const q = env.getQueueSnapshot();
    return q.length === 1 && q[0].status === "done";
  });

  const [doneJob] = env.getQueueSnapshot();
  assert.equal(doneJob.id, "job-dl-interrupted");
  assert.equal(doneJob.status, "done");
  assert.equal(doneJob.downloadId, 52);
  assert.equal(doneJob.article, undefined);
  assert.equal(doneJob.message, undefined);

  assert.equal(env.stats.nativeConnectCalls, 1);
  assert.equal(env.stats.downloadCalls, 1);
  assert.equal(env.getDownloads().length, 2); // #51 (old interrupted) + #52 (single retry download)
  assert.equal(env.getBadgeText(), "");
  assert.equal(env.isOffscreenOpen(), false);
});
