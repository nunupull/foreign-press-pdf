import { installCrashNet } from "./crash-net.js";
import { SETTINGS_KEY, loadSettings, summarizeSettings } from "./settings.js";

const generate = document.querySelector("#generate");
const check = document.querySelector("#check");
const profile = document.querySelector("#profile");
const openOptions = document.querySelector("#open-options");
const togglePaste = document.querySelector("#toggle-paste");
const pastePanel = document.querySelector("#paste-panel");
const pasteTitle = document.querySelector("#paste-title");
const pasteText = document.querySelector("#paste-text");
const submitPaste = document.querySelector("#submit-paste");
const cancelPaste = document.querySelector("#cancel-paste");
const notice = document.querySelector("#notice");
const connection = document.querySelector("#connection");
const list = document.querySelector("#jobs");
const empty = document.querySelector("#empty");
const count = document.querySelector("#count");
const queueTools = document.querySelector("#queue-tools");
const retryAll = document.querySelector("#retry-all");
const clearDone = document.querySelector("#clear-done");

installCrashNet("popup", () => profile?.textContent || "");

const queueKey = "readingPdfQueue";
const ACTIVE = new Set(["connect", "brief", "enrich", "layout", "compile"]);
const order = { connect: 0, brief: 0, enrich: 0, layout: 0, compile: 0, download: 0, queued: 1, error: 2, done: 3 };
let activeTab;
let supported = false;
let revision = 0;

function showMessage(node, text, error = false) {
  node.textContent = text;
  node.dataset.error = String(error);
  node.hidden = !text;
}

function addText(parent, tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  parent.append(node);
  return node;
}

function action(parent, label, handler, extraClass = "") {
  const button = addText(parent, "button", label, extraClass ? "link " + extraClass : "link");
  button.type = "button";
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      const result = await handler();
      if (result?.ok === false) showMessage(notice, result.message, true);
      else if (result?.message) showMessage(notice, result.message, false);
    } catch {
      showMessage(notice, "操作未完成，请重试。", true);
    } finally {
      button.disabled = false;
    }
  });
}

function jobRow(job) {
  const row = document.createElement("li");
  row.className = "job";
  row.dataset.state = job.status;
  row.dataset.id = job.id;
  if (job.warnings) row.dataset.warn = "true";

  addText(row, "h3", job.title);
  addText(row, "p", [job.publisher, job.words + " 词"].filter(Boolean).join(" · "), "media");

  const batch = "已完成 " + (job.completed || 0) + "/" + (job.total || 1) + " 组";
  const status = {
    queued: "等待生成",
    connect: "正在连接本机助手与模型",
    brief: "正在梳理全文语境与术语表",
    enrich: job.retrying ? batch + " · 正在重试第 " + job.part + " 组"
      : job.reused ? batch + " · 已复用缓存分组" : batch + " · 正在生成译文与词汇",
    layout: "正在合并段落，编写复盘与导图",
    compile: job.resources ? "LaTeX 正在下载字体与宏包"
      : job.review ? "正在微调栏宽与试排问题" : "正在按页排布正文与词汇栏",
    download: "PDF 已生成，正在下载",
    done: job.warnings ? "已下载 · 有排版提示" : "已下载",
    error: job.message || "生成失败，可以重试。",
  };
  addText(row, "p", status[job.status] || "处理中…", "detail");

  if (job.status === "enrich" && job.total > 0) {
    const progress = document.createElement("progress");
    progress.max = job.total;
    progress.value = job.completed || 0;
    progress.setAttribute("aria-label", "段落生成进度");
    row.append(progress);
  }

  if (job.status === "done" && Array.isArray(job.warningMessages) && job.warningMessages.length) {
    const ul = document.createElement("ul");
    ul.className = "warnings";
    for (const msg of job.warningMessages) addText(ul, "li", msg);
    row.append(ul);
  }

  const actions = document.createElement("div");
  actions.className = "actions";
  if (job.status === "done") {
    action(actions, "显示 PDF", async () => {
      const [file] = await chrome.downloads.search({ id: job.downloadId });
      if (file?.exists) chrome.downloads.show(job.downloadId);
      else await chrome.tabs.create({ url: "chrome://downloads/" });
    });
    action(actions, "移除", () => chrome.runtime.sendMessage({ type: "remove", id: job.id }));
    row.append(actions);
  } else if (job.status === "error") {
    action(actions, "重试", () => chrome.runtime.sendMessage({ type: "retry", id: job.id }));
    action(actions, "移除", () => chrome.runtime.sendMessage({ type: "remove", id: job.id }));
    row.append(actions);
  } else if (job.status === "queued" || ACTIVE.has(job.status)) {
    action(
      actions,
      job.status === "queued" ? "取消" : "中止",
      () => chrome.runtime.sendMessage({ type: "cancel", id: job.id }),
      "danger",
    );
    row.append(actions);
  }
  return row;
}

function render(queue = []) {
  const open = queue.filter((job) => (order[job.status] ?? 0) <= 1).length;
  const failed = queue.filter((job) => job.status === "error").length;
  const done = queue.filter((job) => job.status === "done").length;
  count.textContent = [open && open + " 篇待完成", failed && failed + " 篇失败"].filter(Boolean).join(" · ");
  retryAll.hidden = failed < 1;
  clearDone.hidden = done < 1;
  queueTools.hidden = retryAll.hidden && clearDone.hidden;
  empty.hidden = queue.length > 0;

  const rows = [...queue].reverse().sort((left, right) =>
    (order[left.status] ?? 0) - (order[right.status] ?? 0) ||
    (left.status === "queued" ? queue.indexOf(left) - queue.indexOf(right) : 0));

  const active = document.activeElement;
  const focusedJob = active?.closest(".job")?.dataset.id;
  const focusedText = active?.textContent;
  list.replaceChildren(...rows.map(jobRow));
  if (focusedJob) {
    Array.from(list.querySelectorAll(".job button")).find((button) =>
      button.closest(".job").dataset.id === focusedJob && button.textContent === focusedText)?.focus();
  }
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes[queueKey]) {
    revision++;
    render(changes[queueKey].newValue);
  }
  if (changes[SETTINGS_KEY]) {
    profile.textContent = summarizeSettings(changes[SETTINGS_KEY].newValue);
  }
});

openOptions.addEventListener("click", () => {
  chrome.runtime.openOptionsPage();
});

togglePaste.addEventListener("click", () => {
  pastePanel.hidden = !pastePanel.hidden;
  if (!pastePanel.hidden) pasteText.focus();
});

cancelPaste.addEventListener("click", () => {
  pastePanel.hidden = true;
});

submitPaste.addEventListener("click", async () => {
  const text = pasteText.value.trim();
  if (!text) {
    showMessage(notice, "请先粘贴英文文章正文。", true);
    return;
  }
  submitPaste.disabled = true;
  try {
    const response = await chrome.runtime.sendMessage({
      type: "paste",
      title: pasteTitle.value.trim(),
      text,
    });
    showMessage(notice, response?.message || "未能加入队列。", !response?.ok);
    if (response?.ok) {
      pasteTitle.value = "";
      pasteText.value = "";
      pastePanel.hidden = true;
    }
  } catch {
    showMessage(notice, "无法提交粘贴内容，请重试。", true);
  } finally {
    submitPaste.disabled = false;
  }
});

retryAll.addEventListener("click", () => chrome.runtime.sendMessage({ type: "retryAll" }));
clearDone.addEventListener("click", () => chrome.runtime.sendMessage({ type: "clearDone" }));

generate.addEventListener("click", async () => {
  generate.disabled = true;
  showMessage(notice, "正在读取当前文章…");
  try {
    const response = await chrome.runtime.sendMessage({ type: "generate", tabId: activeTab.id });
    showMessage(notice, response?.message || "未能添加文章，请重试。", !response?.ok);
  } catch {
    showMessage(notice, "无法启动扩展。请重新打开后重试。", true);
  } finally {
    generate.disabled = !supported;
  }
});

check.addEventListener("click", async () => {
  check.disabled = true;
  showMessage(connection, "正在检查…");
  try {
    const result = await chrome.runtime.sendMessage({ type: "check" });
    showMessage(connection, result?.message || "没有收到本机助手的响应。", !result?.ok);
  } catch {
    showMessage(connection, "请重新打开扩展后再次检查。", true);
  } finally {
    check.disabled = false;
  }
});

try {
  const initialRevision = revision;
  const [[tab], response, settings] = await Promise.all([
    chrome.tabs.query({ active: true, currentWindow: true }),
    chrome.runtime.sendMessage({ type: "status" }),
    loadSettings(),
  ]);
  profile.textContent = summarizeSettings(settings);
  activeTab = tab;
  supported = /^https?:\/\//i.test(activeTab?.url || "");
  generate.disabled = !supported;
  if (!supported) showMessage(notice, "当前标签页不是网页；可打开英文文章或点击「粘贴文本」。");
  if (!response?.ok) showMessage(notice, response?.message || "暂时无法读取队列。", true);
  else if (revision === initialRevision) render(response.queue);
} catch {
  showMessage(notice, "暂时无法读取队列，请重新打开扩展。", true);
}
