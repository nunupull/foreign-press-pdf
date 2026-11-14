export async function extractArticle(pageUrl = location.href) {
  const url = new URL(pageUrl);
  const host = url.hostname;
  const onDomain = (domain) => host === domain || host.endsWith("." + domain);
  const ft = onDomain("ft.com");
  const bloomberg = onDomain("bloomberg.com");
  const wsj = onDomain("wsj.com");
  const fail = (message) => ({ ok: false, message });
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    return fail("请打开一篇英文文章，然后加入生成队列。");
  }

  const clean = (value) => value.replace(/\s+/gu, " ").trim();
  const meta = (name) => document.querySelector(
    'meta[property="' + name + '"],meta[name="' + name + '"]',
  )?.content?.trim() || "";
  const words = (value) => value.match(/[A-Za-z0-9]+(?:[’'-][A-Za-z0-9]+)*/g)?.length || 0;
  const visibility = new WeakMap();

  function visible(node) {
    if (visibility.has(node)) return visibility.get(node);
    const rect = node.getBoundingClientRect();
    let shown = rect.width > 1 && rect.height > 1 &&
      !node.closest('[hidden],[aria-hidden="true"],[inert],script,style,template,noscript');
    for (let item = node; shown && item; item = item.parentElement) {
      const style = getComputedStyle(item);
      if (style.display === "none" || style.visibility !== "visible" ||
          Number(style.opacity) === 0 || style.contentVisibility === "hidden" ||
          (style.clip !== "auto" && style.clip !== "") || (style.clipPath && style.clipPath !== "none") ||
          (style.maskImage && style.maskImage !== "none")) {
        shown = false;
      } else if (/^(hidden|clip)$/.test(style.overflowY) && style.display !== "inline") {
        const bounds = item.getBoundingClientRect();
        if (item === node ? node.scrollHeight > node.clientHeight + 4
          : rect.top < bounds.top - 3 || rect.bottom > bounds.bottom + 3) shown = false;
      }
    }
    visibility.set(node, shown);
    return shown;
  }

  function visibleText(node) {
    const pieces = [];
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(child) {
        if (child.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
        if (child.matches("br")) return visible(child.parentElement) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
        if (child.matches("script,style,template,noscript,svg,button,[hidden],[inert],[aria-hidden=true]")) {
          return NodeFilter.FILTER_REJECT;
        }
        if (getComputedStyle(child).display === "contents") return NodeFilter.FILTER_SKIP;
        return visible(child) ? NodeFilter.FILTER_SKIP : NodeFilter.FILTER_REJECT;
      },
    });
    for (let part = walker.nextNode(); part; part = walker.nextNode()) {
      pieces.push(part.nodeType === Node.TEXT_NODE ? part.nodeValue : " ");
    }
    return clean(pieces.join(""));
  }

  const barrier = [
    "#paywall", "#regwall", '[data-testid="paywall"]', '[data-component="paywall"]',
    '[data-component="regwall"]', '[data-test-id="paywall"]',
    ".regwall", ".paywall", ".fence-body", ".barrier-page",
    '[class*="paywall"]', '[class*="Paywall"]',
  ].join(",");
  // Some publishers mark the readable article itself with the paywall class.
  const wallCopy = /^(?:please )?(?:(?:subscribe|sign in|log in|register) to (?:continue|keep) reading|(?:subscribe|sign in|log in) to read (?:the full|this) article|continue reading (?:with a subscription|by subscribing)|unlock (?:this|the full) article|(?:this (?:article|content) is (?:exclusive to|for)|available to) subscribers(?: only)?|you(?:’ve|'ve| have) reached your (?:free|article) limit)\b/iu;
  const wallAction = /^(?:subscribe(?: now| today)?|sign in|log in|start your (?:free )?trial)$/iu;
  const hasWallCopy = (node) => wallCopy.test(clean(node.textContent || "")) &&
    visible(node) && wallCopy.test(visibleText(node));
  const wallControls = 'button,a,[role="button"]';
  const isWallControl = (control) => !control.closest("p,nav,footer,figure") &&
    visible(control) && wallAction.test(visibleText(control));

  const excluded = [
    "nav", "aside", "footer", "header", "figure", "figcaption", "form", "dialog", "button",
    '[role="navigation"]', '[role="complementary"]', '[role="dialog"]',
    "[data-ad-unit]", '[data-component="newsletter"]', '[data-component="related"]',
    '[itemprop="datePublished"]', '[itemprop="dateModified"]', '[data-testid="article-byline"]',
    '[data-testid="publication-date"]', '[data-component="article-meta"]',
    '.article__byline', '.article__published', '.article__timestamp', '.article__author',
    '[data-component*="takeaways"]', '[data-testid*="takeaway"]', '[class*="takeaway"]',
    '[data-trackable="related-articles"]', ".n-content-recommended", ".related-content",
    ".related-posts", ".comments", "#comments", "#comments_sector", ".comment-list", '[class*="recommendation"]',
    '[class*="subscribe-box"]', '[class*="subscription-box"]', '[class*="cookie-banner"]',
    ...(bloomberg ? ['[data-component^="plug-"]', '[class*="ErrorDisplay"]'] : []),
    ...(wsj ? [".article-header", '[data-type="video"]', '[data-type="image"]', '[class*="AuthorBio"]'] : []),
  ].join(",");
  const headings = "h2,h3,h4";
  const paragraphs = 'p,blockquote,[data-component="paragraph"],[data-testid="paragraph"],[data-type="paragraph"]';
  const blocksSelector = headings + "," + paragraphs;
  const boilerplate = /^(?:you (?:may|might) also (?:like|enjoy)|recommended (?:reading|stories)|related (?:articles|stories)|more from bloomberg|follow the topics in this article|explore more|sign up(?: for .+)?|read more)\s*[:：]?\s*$/iu;
  const promotion = /^(?:unlock (?:the|this)|get the (?:newsletter|latest headlines)|sign up (?:to|for)|subscribe (?:to|for)|this article is for subscribers only|you(?:’ve|'ve| have) reached your (?:free|article) limit|we noticed that you(?:’re|'re| are) using an ad blocker|already a subscriber)/iu;
  const timeLabel = /^(?:(?:originally|first|last)\s+)?(?:published|updated)\s*(?:yesterday|today|\d+\s*(?:seconds?|minutes?|hours?|days?|weeks?)\s*ago|(?:on\s*)?(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\w{3,9}\s+\d{1,2}(?:,\s*\d{4})?|\d{1,2}\s+\w{3,9}(?:\s+\d{4})?))(?:\s+(?:at\s+)?\d{1,2}:\d{2}(?:\s+[A-Z]{2,4})?)?[.!]?$/iu;
  const publisherPromo = /^(?:find out about our latest stories first\b|experience the (?:FT|Financial Times) come to life\b|follow (?:the )?FT Weekend (?:on|for)\b|copyright\s*©|appeared in the .{1,80} print edition\b)/iu;
  const ftByline = /^[\p{L}\p{M}’.'-]+(?:\s+[\p{L}\p{M}’.'-]+){1,4} is (?:the )?(?:FT|Financial Times)(?:[’']\s*s)? [\p{L}\p{M}\s,&'-]{0,75}\b(?:bureau chief|correspondent|editor|reporter|columnist)[.!]?$/iu;

  const main = document.querySelector('main,[role="main"]');
  const articles = Array.from(document.querySelectorAll("article")).filter(
    (node) => !node.closest(excluded) && visible(node),
  );
  const usableTitle = (node) => !node.closest("nav,aside,footer,[role=navigation]") && visible(node);
  const currentTitle = bloomberg && Array.from(document.querySelectorAll("article.current h1")).find(usableTitle);
  const titleNode = (wsj && Array.from(document.querySelectorAll(".article-header h1")).find(usableTitle))
    || currentTitle || Array.from(document.querySelectorAll("article h1")).find(usableTitle)
    || (main && Array.from(main.querySelectorAll("h1")).find(usableTitle))
    || Array.from(document.querySelectorAll("h1")).find(usableTitle);
  const publisher = clean(ft ? "Financial Times" : bloomberg ? "Bloomberg" : wsj ? "The Wall Street Journal"
    : meta("og:site_name") || meta("application-name") || host.replace(/^www\./, "")).slice(0, 72);
  const titleText = clean((titleNode && visibleText(titleNode)) || meta("og:title") || document.title);
  const titleParts = titleText.split(/(\s+(?:\||[-–—])\s+)/);
  const title = titleParts.length > 1 && titleParts.at(-1).toLowerCase() === publisher.toLowerCase()
    ? titleParts.slice(0, -2).join("") : titleText;
  if (!title || title.length > 500) return fail("文章标题缺失或过长。请确认页面加载完成。");
  const wsjStory = wsj && titleNode?.closest(".article-container");
  const articleContainer = titleNode?.closest("article") || wsjStory?.querySelector("article");
  const scope = articleContainer || main || document;
  function mayBlockArticle(node) {
    const containingArticle = node.closest("article");
    return !node.closest("nav,footer,figure,aside") &&
      (!containingArticle || !articleContainer || containingArticle === articleContainer);
  }
  const wallText = Array.from(document.querySelectorAll('h1,h2,h3,p,[role="heading"]'))
    .some((node) => mayBlockArticle(node) && hasWallCopy(node));
  const wallPrompt = Array.from(document.querySelectorAll(barrier)).some((node) => {
    if (!mayBlockArticle(node) || !visible(node)) return false;
    return hasWallCopy(node) || (node.matches(wallControls)
      ? isWallControl(node) : Array.from(node.querySelectorAll(wallControls)).some(isWallControl));
  });
  if (wallText || wallPrompt) {
    return fail("页面显示订阅或登录提示。请打开可以阅读全文的文章。");
  }
  const deckNode = Array.from((wsjStory || scope).querySelectorAll(
    '[data-testid="standfirst"],.article__standfirst,.standfirst,[data-component="subtitle"],.article-deck,.article-subtitle' +
    (wsj ? ',.article-header h2[class*="NormalDek"]' : ""),
  )).find(visible);
  const deck = deckNode ? visibleText(deckNode).slice(0, 900) : "";

  const extracted = new WeakMap();
  function readBlock(node) {
    if (extracted.has(node)) return extracted.get(node);
    let result;
    if ((!articleContainer || node.closest("article") === articleContainer) &&
        !node.closest(excluded) && visible(node) &&
        (node.matches("p," + headings) || !node.querySelector("p," + headings))) {
      const text = visibleText(node);
      if (text && text !== title && text !== deck && !boilerplate.test(text) &&
          !promotion.test(text) && !timeLabel.test(text) && !publisherPromo.test(text) && !wallCopy.test(text) &&
          !(ft && ftByline.test(text))) {
        const type = node.matches(headings) ? "heading" : "paragraph";
        const count = type === "paragraph" ? words(text) : 0;
        const linkCount = Array.from(node.querySelectorAll("a"))
          .reduce((sum, link) => sum + words(link.innerText), 0);
        const anchorList = (count < 18 && linkCount >= count * 0.7 && linkCount > 0)
          || (linkCount > 24 && linkCount >= count * 0.85);
        if (type === "heading" || (count > 0 && !anchorList)) {
          result = { type, text, count, keepSeparate: Boolean(node.closest("blockquote,li")) };
        }
      }
    }
    extracted.set(node, result);
    return result;
  }

  function scan(roots) {
    const nodes = new Set();
    for (const root of roots) {
      for (const node of root.querySelectorAll(blocksSelector)) nodes.add(node);
      if (root.matches(blocksSelector)) nodes.add(root);
    }
    const ordered = Array.from(nodes).sort((a, b) =>
      a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
    const blocks = [];
    let totalWords = 0;
    let paragraphCount = 0;
    let substantialWords = 0;
    for (const node of ordered) {
      const block = readBlock(node);
      if (!block || blocks.at(-1)?.text === block.text) continue;
      blocks.push({ type: block.type, text: block.text, ...(block.keepSeparate && { keepSeparate: true }) });
      totalWords += block.count;
      paragraphCount += Number(block.type === "paragraph");
      if (block.count >= 16) substantialWords += block.count;
    }
    return { blocks, totalWords, paragraphCount, substantialWords };
  }

  const enough = (body) => body.totalWords >= 60 && body.substantialWords >= 45 &&
    (body.paragraphCount >= 2 || body.totalWords >= 100);
  const explicitBody = '[itemprop="articleBody"],[data-testid="article-body"],[data-component="article-body"],' +
    '.entry-content,.post-content,.article-content,.article__body,.article-body,.story-content';
  const vendorBody = ft
    ? '[itemprop="articleBody"],.article__content-body,.n-content-body,#article-body,[data-trackable="article-body"],[data-testid="article-body"]'
    : bloomberg
      ? '[itemprop="articleBody"],[data-component="article-body"],[data-component="body-copy"],[data-testid="article-body"],.body-copy-v2,.article-body,.body-content,[class*="body-copy"]'
      : wsj ? '[itemprop="articleBody"],[data-testid="article-body"],section:has(p[data-type="paragraph"])' : "";
  const validRoot = (node) => !node.closest(excluded) && (visible(node) || getComputedStyle(node).display === "contents");
  function bodyRoots(selector) {
    const roots = Array.from(scope.querySelectorAll(selector));
    if (scope.matches?.(selector)) roots.unshift(scope);
    return roots.filter(validRoot);
  }
  let found = vendorBody ? scan(bodyRoots(vendorBody)) : null;
  if (!found || !enough(found)) {
    const candidates = new Map(bodyRoots(explicitBody).map((root) => [root, 230]));
    for (const article of (articleContainer ? [articleContainer] : articles.slice(0, 80))) {
      if (!candidates.has(article)) candidates.set(article, articleContainer === article ? 175 : 85);
    }
    if (!articleContainer && main && !candidates.has(main)) candidates.set(main, 25);
    for (const p of Array.from(scope.querySelectorAll("p")).slice(0, 240)) {
      if ((readBlock(p)?.count || 0) < 16) continue;
      let root = p.parentElement;
      for (let depth = 0; depth < 4 && root && root !== document.body; depth++, root = root.parentElement) {
        if (!candidates.has(root) && validRoot(root)) candidates.set(root, 0);
        if (root === scope) break;
      }
    }
    let best = -Infinity;
    for (const [root, weight] of candidates) {
      const body = scan([root]);
      if (!enough(body)) continue;
      const score = 64 * Math.log2(body.substantialWords) + weight
        + Math.min(body.paragraphCount, 8) * 5;
      if (score > best) {
        best = score;
        found = body;
      }
    }
  }
  if (!found || !enough(found)) {
    return fail("没有读到完整的英文正文。请展开文章，确认加载完成后重试。");
  }
  if (!titleNode && !/^(article|newsarticle)$/i.test(meta("og:type")) && !vendorBody) {
    return fail("当前页面可能是文章列表。请打开一篇英文文章。");
  }
  if (found.blocks.length > 350 || found.blocks.reduce((n, block) => n + block.text.length, 0) > 65000) {
    return fail("正文超过单篇生成上限（65,000 字符或 350 段）。");
  }

  let sourceUrl = url;
  const canonical = document.querySelector('link[rel="canonical"]')?.href;
  if (canonical) {
    try {
      const candidate = new URL(canonical);
      if (["http:", "https:"].includes(candidate.protocol) && !candidate.username && !candidate.password &&
          candidate.hostname.replace(/^www\./, "") === host.replace(/^www\./, "")) {
        sourceUrl = candidate;
      }
    } catch { /* The open page is a valid source when its canonical URL is unavailable. */ }
  }
  const query = sourceUrl.search.slice(1);
  if (query) {
    const parameters = query.split("&").filter((part) => {
      const name = new URLSearchParams(part).keys().next().value || "";
      return !/^(?:utm_|fbclid$|gclid$|mc_cid$|mc_eid$)/i.test(name);
    });
    sourceUrl.search = parameters.join("&");
  }
  if (sourceUrl.href.length > 4096) return fail("原文链接过长，无法添加到队列。");

  const publishedDates = [
    meta("article:published_time"), meta("parsely-pub-date"), meta("datePublished"), meta("dc.date.issued"),
    bloomberg ? meta("iso-8601-publish-date") : "", wsj ? meta("article.published") : "",
    document.querySelector('time[itemprop="datePublished"],time[data-testid="publication-date"]')?.dateTime,
    (articleContainer || main)?.querySelector("header time[datetime]")?.dateTime,
  ];
  const published = publishedDates.reduce((stamp, value) =>
    stamp || value?.match(/^\d{4}-\d\d-\d\d(?=$|[T\s])/)?.[0] || "", "");

  async function leadFigure() {
    const imageScope = wsjStory || scope;
    const images = Array.from(imageScope.querySelectorAll("img"));
    const mainImage = Array.from(document.querySelectorAll(
      'meta[property="og:image"],meta[property="og:image:secure_url"]',
    )).map((node) => node.content?.trim()).filter(Boolean);
    const candidates = [];
    for (const [index, image] of images.entries()) {
      if (!image.complete || image.naturalWidth < 300 || image.naturalHeight < 140 || !visible(image) ||
          image.closest("nav,aside,footer,button,[data-ad-unit],[data-type=video],[class*=recommendation]") ||
          (articleContainer && image.closest("article") && image.closest("article") !== articleContainer)) continue;
      const address = image.currentSrc || image.src;
      const renderedWidth = image.getBoundingClientRect().width;
      if (renderedWidth < 145 || image.naturalWidth / image.naturalHeight > 5 ||
          !/^(?:https?:|blob:|data:image\/)/i.test(address)) continue;
      const figure = image.closest(
        'figure,[data-component="article-image"],[class*="ledeImage"],[class*="lead-image"],[class*="main-image"],[data-type="image"]',
      );
      if (!figure && !mainImage.includes(address) &&
          !image.closest('header,.article-header,[class*="lede"],[itemprop="articleBody"]')) continue;
      const captionNode = figure?.querySelector('figcaption,[data-component="caption"],[class*="caption"]');
      const caption = captionNode && visible(captionNode) ? visibleText(captionNode).slice(0, 220) : "";
      const score = (mainImage.includes(address) ? 260 : 0) +
        (image.closest('header,[class*="lede"],[class*="lead-image"]') ? 160 : 0) +
        Math.min(renderedWidth, 700) / 5 - index * 8;
      candidates.push({ image, caption, score });
    }
    for (const { image, caption } of candidates.sort((a, b) => b.score - a.score).slice(0, 2)) {
      for (const longest of [650, 480, 350]) {
        const scale = Math.min(1, longest / Math.max(image.naturalWidth, image.naturalHeight));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        try {
          const context = canvas.getContext("2d", { alpha: false });
          context.fillStyle = "white";
          context.fillRect(0, 0, canvas.width, canvas.height);
          context.drawImage(image, 0, 0, canvas.width, canvas.height);
          const png = canvas.toDataURL("image/png").split(",")[1] || "";
          if (png && png.length <= 290000) return { png, caption };
        } catch {
          // CDN images can be displayed by Chrome without exposing their pixels to the page.
          const rect = image.getBoundingClientRect();
          if (rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight &&
              !document.fullscreenElement) {
            const unobstructed = [[.04, .04], [.96, .04], [.5, .5], [.04, .96], [.96, .96]]
              .every(([x, y]) => document.elementFromPoint(rect.x + rect.width * x, rect.y + rect.height * y) === image);
            if (unobstructed) {
              return { caption, crop: { x: rect.x / innerWidth, y: rect.y / innerHeight,
                width: rect.width / innerWidth, height: rect.height / innerHeight } };
            }
          }
          break;
        }
      }
    }
    return null;
  }
  const lead = await leadFigure();
  return {
    ok: true,
    article: {
      title, deck, publisher,
      section: clean(meta("article:section")).slice(0, 70),
      date: published,
      url: sourceUrl.href,
      blocks: found.blocks,
    },
    words: found.totalWords,
    ...(lead && { lead }),
  };
}
