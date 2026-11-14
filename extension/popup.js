const generate = document.querySelector("#generate");
const check = document.querySelector("#check");
const notice = document.querySelector("#notice");
const connection = document.querySelector("#connection");
const list = document.querySelector("#jobs");
const empty = document.querySelector("#empty");
const count = document.querySelector("#count");
const queueKey = "readingPdfQueue";
const order = { connect: 0, enrich: 0, layout: 0, compile: 0, download: 0, queued: 1, error: 2, done: 3 };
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

function action(parent, label, handler) {
  const button = addText(parent, "button", label, "link");
  button.type = "button";
  button.addEventListener("click", async () => {
    button.disabled = true;
    try {
      const result = await handler();
      if (result?.ok === false) showMessage(notice, result.message, true);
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
  addText(row, "h3", job.title);
  addText(row, "p", [job.publisher, job.words + " 词"].join(" · "), "media");
  const batch = "已完成 " + (job.completed || 0) + "/" + (job.total || 1) + " 组";
  const status = {
    queued: "等待生成",
    connect: "正在连接本机 Codex",
    enrich: job.retrying ? batch + " · 正在重试第 " + job.part + " 组"
      : job.reused ? batch + " · 已复用部分生成结果" : batch + " · 正在生成",
    layout: "正在梳理全文，编写导图和练习",
    compile: job.resources ? "LaTeX 正在准备字体与宏包"
      : job.review ? "正在调整试排发现的问题" : "正在按页排版正文和词汇栏",
    download: "PDF 已生成，正在下载",
    done: job.warnings ? "已下载 · 建议检查排版" : "已下载",
    error: job.message || "生成失败，可以重试。",
  };
  addText(row, "p", status[job.status], "detail");
  if (job.status === "enrich" && job.total > 0) {
    const progress = document.createElement("progress");
    progress.max = job.total;
    progress.value = job.completed || 0;
    progress.setAttribute("aria-label", "段落生成进度");
    row.append(progress);
  }

  if (job.status === "done" || job.status === "error") {
    const actions = document.createElement("div");
    actions.className = "actions";
    row.append(actions);
    if (job.status === "done") {
      action(actions, "显示 PDF", async () => {
        const [file] = await chrome.downloads.search({ id: job.downloadId });
        if (file?.exists) chrome.downloads.show(job.downloadId);
        else await chrome.tabs.create({ url: "chrome://downloads/" });
      });
    } else {
      action(actions, "重试", () => chrome.runtime.sendMessage({ type: "retry", id: job.id }));
      action(actions, "移除", () => chrome.runtime.sendMessage({ type: "remove", id: job.id }));
    }
  }
  return row;
}

function render(queue = []) {
  const open = queue.filter((job) => order[job.status] <= 1).length;
  const failed = queue.filter((job) => job.status === "error").length;
  count.textContent = [open && open + " 篇待完成", failed && failed + " 篇失败"].filter(Boolean).join(" · ");
  empty.hidden = queue.length > 0;
  const rows = [...queue].reverse().sort((left, right) =>
    order[left.status] - order[right.status] ||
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
  if (area === "local" && changes[queueKey]) {
    revision++;
    render(changes[queueKey].newValue);
  }
});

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
  const [[tab], response] = await Promise.all([
    chrome.tabs.query({ active: true, currentWindow: true }),
    chrome.runtime.sendMessage({ type: "status" }),
  ]);
  activeTab = tab;
  supported = /^https?:\/\//i.test(activeTab?.url || "");
  generate.disabled = !supported;
  if (!supported) showMessage(notice, "请打开英文文章所在的网页。");
  if (!response?.ok) showMessage(notice, response?.message || "暂时无法读取队列。", true);
  else if (revision === initialRevision) render(response.queue);
} catch {
  showMessage(notice, "暂时无法读取队列，请重新打开扩展。", true);
}
