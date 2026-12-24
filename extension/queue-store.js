export const QUEUE = "readingPdfQueue";
export const EXTRA_BLOBS = "readingPdfExtraBlobs";
export const ARTICLE_PREFIX = "readingPdfArticle:";
export const GENERATING = new Set(["connect", "brief", "enrich", "layout", "compile"]);
export const MAX_OPEN_JOBS = 32;
export const MAX_HISTORY = 16;

let writes = Promise.resolve();

export const articleKey = (id) => ARTICLE_PREFIX + id;

export async function getQueue() {
  return (await chrome.storage.local.get(QUEUE))[QUEUE] || [];
}

export async function getArticle(id) {
  return (await chrome.storage.local.get(articleKey(id)))[articleKey(id)] || null;
}

export async function saveArticle(id, article) {
  await chrome.storage.local.set({ [articleKey(id)]: article });
}

export async function deleteArticle(id) {
  await chrome.storage.local.remove(articleKey(id)).catch(() => {});
}

export function editQueue(edit) {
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
      chrome.action.setBadgeBackgroundColor({ color: "#C2410C" }),
    ]);
    return next;
  });
  writes = change;
  return change;
}

export function editJob(id, edit) {
  return editQueue((queue) => {
    const current = queue.find((job) => job.id === id);
    if (!current) return queue;
    const next = edit(current);
    return next === current ? queue : queue.map((job) => (job === current ? next : job));
  });
}

export function setJob(id, status, fields = {}) {
  return editJob(id, (job) => ({ ...job, status, ...fields }));
}

export function requeue(job) {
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

export async function getExtraBlobs() {
  return (await chrome.storage.local.get(EXTRA_BLOBS))[EXTRA_BLOBS] || {};
}

export async function trackExtraBlob(url, filename) {
  const current = await getExtraBlobs();
  current[url] = filename;
  await chrome.storage.local.set({ [EXTRA_BLOBS]: current }).catch(() => {});
}

export async function lookupExtraFilename(url) {
  const current = await getExtraBlobs();
  return current[url] || null;
}

export async function popExtraBlob(downloadUrl) {
  if (!downloadUrl) return false;
  const current = await getExtraBlobs();
  if (!Object.hasOwn(current, downloadUrl)) return false;
  delete current[downloadUrl];
  await chrome.storage.local.set({ [EXTRA_BLOBS]: current }).catch(() => {});
  return true;
}
