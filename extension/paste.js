export function todayLocal() {
  const date = new Date();
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, "0")).join("-");
}

export function safeBaseName(job) {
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

export function safeFilename(job, ext = "pdf") {
  return safeBaseName(job) + "." + ext;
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
