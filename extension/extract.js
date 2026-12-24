export function extractArticle(pageUrl = location.href) {
  const fail = (message) => ({ ok: false, message });
  try {
    const url = new URL(pageUrl);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      return fail("请打开一篇英文文章，然后加入生成队列。");
    }

    const host = url.hostname.toLowerCase();
    const onDomain = (domain) => host === domain || host.endsWith("." + domain);
    const clean = (value) => String(value || "").replace(/\s+/gu, " ").trim();
    const meta = (name) => document.querySelector(
      'meta[property="' + name + '"],meta[name="' + name + '"]',
    )?.content?.trim() || "";

    // Declarative site rules table (kept inside extractArticle because executeScript serializes func.toString()).
    const SITE_PROFILES = [
      {
        id: "ft",
        domains: ["ft.com"],
        publisher: "Financial Times",
        title: 'h1[data-testid="headline"],h1.o-topper__headline,.topper__headline',
        body: '[itemprop="articleBody"],.article__content-body,.n-content-body,.article-grid__body,#article-body,[data-trackable="article-body"],[data-testid="article-body"]',
        excluded: ['.o-ads', '[data-trackable="inline-promo"]', '.n-content-layout__slot--ad'],
        filterByline: true,
      },
      {
        id: "bloomberg",
        domains: ["bloomberg.com"],
        publisher: "Bloomberg",
        title: "article.current h1",
        body: '[itemprop="articleBody"],[data-component="article-body"],[data-component="body-copy"],[data-testid="article-body"],.body-copy-v2,.article-body,.body-content,[class*="body-copy"]',
        excluded: ['[data-component^="plug-"]', '[class*="ErrorDisplay"]'],
        dateMeta: "iso-8601-publish-date",
      },
      {
        id: "wsj",
        domains: ["wsj.com"],
        publisher: "The Wall Street Journal",
        title: ".article-header h1",
        deck: '.article-header h2[class*="NormalDek"]',
        body: '[itemprop="articleBody"],[data-testid="article-body"],section:has(p[data-type="paragraph"])',
        excluded: [".article-header", '[data-type="video"]', '[data-type="image"]', '[class*="AuthorBio"]'],
        storyContainer: ".article-container",
        dateMeta: "article.published",
      },
      {
        id: "economist",
        domains: ["economist.com"],
        publisher: "The Economist",
        body: 'section[data-body-id],div[data-component="article-body"],.article__body-text,p[data-component="paragraph"]',
        excluded: ['[data-testid="ad-slot"]', '[data-testid="related-articles"]', '[class*="audio-player"]'],
      },
      {
        id: "nyt",
        domains: ["nytimes.com"],
        publisher: "The New York Times",
        title: '[data-testid="headline"]',
        body: 'section[name="articleBody"],.StoryBodyCompanionColumn',
        excluded: ['[data-testid="companionColumn-0"]', '[data-testid="inline-interactive"]', ".ad-wrapper"],
      },
      {
        id: "atlantic",
        domains: ["theatlantic.com"],
        publisher: "The Atlantic",
        body: 'section[class*="ArticleBody"],[data-testid="article-body"]',
      },
      {
        id: "newyorker",
        domains: ["newyorker.com"],
        publisher: "The New Yorker",
        body: '.body__inner-container,[data-testid="BodyWrapper"]',
      },
      {
        id: "guardian",
        domains: ["theguardian.com"],
        publisher: "The Guardian",
        body: '.article-body-commercial-selector,.article-body-viewer-selector,[data-gu-name="body"]',
        excluded: ['[data-component="rich-link"]', ".submeta", '[data-spacefinder-type="Inline"]'],
      },
      {
        id: "reuters",
        domains: ["reuters.com"],
        publisher: "Reuters",
        body: '[data-testid="Body"],[class*="article-body__content"]',
      },
      {
        id: "nature",
        domains: ["nature.com"],
        publisher: "Nature",
        body: ".c-article-body,.main-content",
        excluded: [".c-article-recommendations", ".c-article-author-list", ".c-article-identifiers"],
      },
      {
        id: "sciam",
        domains: ["scientificamerican.com"],
        publisher: "Scientific American",
        body: ".c-article-body,.main-content",
        excluded: [".c-article-recommendations", ".c-article-author-list", ".c-article-identifiers"],
      },
      {
        id: "substack",
        domains: ["substack.com"],
        detect: () => /substack/i.test(meta("generator")),
        publisher: "",
        title: "h1.post-title",
        body: ".body.markup,.available-content",
        excluded: [".subscription-widget-wrap", ".subscribe-widget", ".post-footer", ".like-button-container", ".footnote-anchor"],
      },
      { id: "hbr", domains: ["hbr.org"], publisher: "Harvard Business Review" },
      { id: "mittr", domains: ["technologyreview.com"], publisher: "MIT Technology Review" },
      { id: "bbc", domains: ["bbc.com", "bbc.co.uk"], publisher: "BBC" },
    ];

    const site = SITE_PROFILES.find((entry) => entry.domains.some(onDomain) || entry.detect?.()) || null;
    const words = (value) => value.match(/[A-Za-z0-9]+(?:[’'-][A-Za-z0-9]+)*/g)?.length || 0;

    const HIDDEN_TAG_OR_ATTR = '[hidden],[aria-hidden="true"],[inert],script,style,template,noscript';
    const styles = new WeakMap();
    const visibility = new WeakMap();
    const inheritedCache = new WeakMap();

    function styleOf(node) {
      let computed = styles.get(node);
      if (!computed) {
        computed = getComputedStyle(node);
        styles.set(node, computed);
      }
      return computed;
    }

    function isStyleHidden(style) {
      return style.display === "none" || style.visibility !== "visible" ||
        Number(style.opacity) === 0 || style.contentVisibility === "hidden" ||
        (style.clip !== "auto" && style.clip !== "") || Boolean(style.clipPath && style.clipPath !== "none") ||
        Boolean(style.maskImage && style.maskImage !== "none");
    }

    // Memoized inherited visibility + overflow clip window across ancestors: O(1) amortized per element.
    function inheritedVisibility(node) {
      if (!node || node.nodeType !== Node.ELEMENT_NODE) {
        return { ok: true, clipTop: -Infinity, clipBottom: Infinity };
      }
      const cached = inheritedCache.get(node);
      if (cached) return cached;
      const parentState = inheritedVisibility(node.parentElement);
      let state;
      if (!parentState.ok || node.matches(HIDDEN_TAG_OR_ATTR)) {
        state = { ok: false, clipTop: 0, clipBottom: 0 };
      } else {
        const style = styleOf(node);
        if (isStyleHidden(style)) {
          state = { ok: false, clipTop: 0, clipBottom: 0 };
        } else {
          let { clipTop, clipBottom } = parentState;
          if (/^(hidden|clip)$/.test(style.overflowY) && style.display !== "inline") {
            const bounds = node.getBoundingClientRect();
            clipTop = Math.max(clipTop, bounds.top);
            clipBottom = Math.min(clipBottom, bounds.bottom);
          }
          state = { ok: true, clipTop, clipBottom };
        }
      }
      inheritedCache.set(node, state);
      return state;
    }

    function visible(node) {
      if (!node || node.nodeType !== Node.ELEMENT_NODE) return false;
      const cached = visibility.get(node);
      if (cached !== undefined) return cached;
      let shown = false;
      const parentState = inheritedVisibility(node.parentElement);
      if (parentState.ok && !node.matches(HIDDEN_TAG_OR_ATTR)) {
        const rect = node.getBoundingClientRect();
        if (rect.width > 1 && rect.height > 1 &&
            rect.top >= parentState.clipTop - 4 && rect.bottom <= parentState.clipBottom + 4) {
          const style = styleOf(node);
          if (!isStyleHidden(style)) {
            shown = !(/^(hidden|clip)$/.test(style.overflowY) && style.display !== "inline" &&
              node.scrollHeight > node.clientHeight + 8);
          }
        }
      }
      visibility.set(node, shown);
      return shown;
    }

    function visibleText(node) {
      if (node.childElementCount === 0) {
        return clean(node.textContent || "");
      }
      const pieces = [];
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
        acceptNode(child) {
          if (child.nodeType === Node.TEXT_NODE) return NodeFilter.FILTER_ACCEPT;
          if (child.matches("br")) return visible(child.parentElement) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
          if (child.matches("script,style,template,noscript,svg,button,[hidden],[inert],[aria-hidden=true]")) {
            return NodeFilter.FILTER_REJECT;
          }
          if (styleOf(child).display === "contents") return NodeFilter.FILTER_SKIP;
          return visible(child) ? NodeFilter.FILTER_SKIP : NodeFilter.FILTER_REJECT;
        },
      });
      for (let part = walker.nextNode(); part; part = walker.nextNode()) {
        pieces.push(part.nodeType === Node.TEXT_NODE ? part.nodeValue : " ");
      }
      return clean(pieces.join(""));
    }

    function readJsonLd() {
      const found = {};
      const scripts = Array.from(document.querySelectorAll('script[type="application/ld+json"]')).slice(0, 12);
      const articleTypes = /(?:^|\/)(?:Article|NewsArticle|ReportageNewsArticle|OpinionNewsArticle|AnalysisNewsArticle|BlogPosting|ScholarlyArticle|WebPage)$/i;
      const visit = (item) => {
        if (!item || typeof item !== "object") return;
        if (Array.isArray(item)) {
          item.forEach(visit);
          return;
        }
        if (Array.isArray(item["@graph"])) visit(item["@graph"]);
        const types = Array.isArray(item["@type"]) ? item["@type"] : [item["@type"]];
        if (!types.some((t) => typeof t === "string" && articleTypes.test(t))) return;
        if (!found.headline && typeof item.headline === "string") found.headline = clean(item.headline);
        if (!found.description && typeof item.description === "string") found.description = clean(item.description);
        if (!found.datePublished && typeof item.datePublished === "string") found.datePublished = item.datePublished.trim();
        if (!found.section) {
          const sec = Array.isArray(item.articleSection) ? item.articleSection[0] : item.articleSection;
          if (typeof sec === "string") found.section = clean(sec);
        }
        if (!found.publisher && item.publisher) {
          const pub = Array.isArray(item.publisher) ? item.publisher[0] : item.publisher;
          if (typeof pub === "string") found.publisher = clean(pub);
          else if (typeof pub?.name === "string") found.publisher = clean(pub.name);
        }
        if (!found.author && item.author) {
          const list = Array.isArray(item.author) ? item.author : [item.author];
          const names = list.map((a) => (typeof a === "string" ? clean(a) : (typeof a?.name === "string" ? clean(a.name) : ""))).filter(Boolean);
          if (names.length) found.author = names.slice(0, 3).join(", ");
        }
      };
      for (const script of scripts) {
        try {
          visit(JSON.parse(script.textContent || ""));
        } catch { /* Ignore malformed JSON-LD blocks. */ }
      }
      return found;
    }
    const ld = readJsonLd();

    const barrier = [
      "#paywall", "#regwall", '[data-testid="paywall"]', '[data-component="paywall"]',
      '[data-component="regwall"]', '[data-test-id="paywall"]', "#gateway-content",
      ".regwall", ".paywall", ".fence-body", ".barrier-page", ".paywall-cta",
      '[class*="paywall"]', '[class*="Paywall"]',
    ].join(",");
    const wallCopy = /^(?:please )?(?:(?:subscribe|sign in|log in|register) to (?:continue|keep) reading|(?:subscribe|sign in|log in) to read (?:the full|this) article|continue reading (?:with a subscription|by subscribing)|unlock (?:this|the full) article|this post is for paid subscribers|(?:this (?:article|content) is (?:exclusive to|for)|available to) subscribers(?: only)?|you(?:’ve|'ve| have) reached your (?:free|article) limit)\b/iu;
    const wallAction = /^(?:subscribe(?: now| today)?|sign in|log in|start your (?:free )?trial)$/iu;
    const hasWallCopy = (node) => wallCopy.test(clean(node.textContent || "")) &&
      visible(node) && wallCopy.test(visibleText(node));
    const wallControls = 'button,a,[role="button"]';
    const isWallControl = (control) => !control.closest("p,nav,footer,figure,header") &&
      visible(control) && wallAction.test(visibleText(control));

    const excluded = [
      "nav", "aside", "footer", "header", "figure", "figcaption", "form", "dialog", "button",
      '[role="navigation"]', '[role="complementary"]', '[role="dialog"]',
      "[data-ad-unit]", '[data-testid^="ad-"]', '[data-testid="ad"]', '[data-testid$="-ad"]',
      '[data-component="newsletter"]', '[data-component="related"]',
      '[itemprop="datePublished"]', '[itemprop="dateModified"]', '[data-testid="article-byline"]',
      '[data-testid="publication-date"]', '[data-component="article-meta"]', '[data-testid="byline"]',
      ".article__byline", ".article__published", ".article__timestamp", ".article__author",
      '[data-component*="takeaways"]', '[data-testid*="takeaway"]', '[class*="takeaway"]',
      '[data-trackable="related-articles"]', ".n-content-recommended", ".related-content",
      ".related-posts", ".comments", "#comments", "#comments_sector", ".comment-list", '[class*="recommendation"]',
      '[class*="subscribe-box"]', '[class*="subscription-box"]', '[class*="subscription-widget"]',
      '[class*="cookie-banner"]', '[class*="newsletter-signup"]', ".subscribe-widget", ".captioned-button-wrap",
      ...(site?.excluded || []),
    ].join(",");

    const excludedMap = new WeakMap();
    function isExcluded(node) {
      if (!node || node.nodeType !== Node.ELEMENT_NODE) return false;
      const hit = excludedMap.get(node);
      if (hit !== undefined) return hit;
      const res = isExcluded(node.parentElement) || node.matches(excluded);
      excludedMap.set(node, res);
      return res;
    }

    const articleMap = new WeakMap();
    function closestArticle(node) {
      if (!node || node.nodeType !== Node.ELEMENT_NODE) return null;
      if (articleMap.has(node)) return articleMap.get(node);
      const res = node.tagName === "ARTICLE" ? node : closestArticle(node.parentElement);
      articleMap.set(node, res);
      return res;
    }

    const headings = "h2,h3,h4";
    const paragraphs = 'p,blockquote,li,[data-component="paragraph"],[data-testid="paragraph"],[data-type="paragraph"]';
    const blocksSelector = headings + "," + paragraphs;
    const BLOCK_TAGS = new Set(["H2", "H3", "H4", "P", "BLOCKQUOTE", "LI"]);
    const SIMPLE_BLOCK_TAGS = new Set(["P", "H2", "H3", "H4"]);
    const isBlockElement = (el) =>
      BLOCK_TAGS.has(el.tagName) ||
      el.getAttribute?.("data-component") === "paragraph" ||
      el.getAttribute?.("data-testid") === "paragraph" ||
      el.getAttribute?.("data-type") === "paragraph";
    const boilerplate = /^(?:you (?:may|might) also (?:like|enjoy)|recommended (?:reading|stories)|related (?:articles|stories)|more from bloomberg|more from the economist|follow the topics in this article|explore more|sign up(?: for .+)?|read more|share this article|listen to this story|thanks for reading)\s*[:：]?\s*$/iu;
    const promotion = /^(?:unlock (?:the|this)|get the (?:newsletter|latest headlines)|sign up (?:to|for)|subscribe (?:to|for)|this article is for subscribers only|you(?:’ve|'ve| have) reached your (?:free|article) limit|we noticed that you(?:’re|'re| are) using an ad blocker|already a subscriber|enjoy more audio and podcasts|for more coverage of .{1,80},? subscribe|support the guardian|if you enjoyed this post)/iu;
    const timeLabel = /^(?:(?:originally|first|last)\s+)?(?:published|updated)\s*(?:yesterday|today|\d+\s*(?:seconds?|minutes?|hours?|days?|weeks?)\s*ago|(?:on\s*)?(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\w{3,9}\s+\d{1,2}(?:,\s*\d{4})?|\d{1,2}\s+\w{3,9}(?:\s+\d{4})?))(?:\s+(?:at\s+)?\d{1,2}:\d{2}(?:\s+[A-Z]{2,4})?)?[.!]?$/iu;
    const publisherPromo = /^(?:find out about our latest stories first\b|experience the (?:FT|Financial Times) come to life\b|follow (?:the )?FT Weekend (?:on|for)\b|copyright\s*\u00a9|appeared in the .{1,80} print edition\b|this article appeared in the .{1,80} section of the print edition\b|reuse this content\b|reporting by .{1,80};\s*editing by\b)/iu;
    const ftByline = /^[\p{L}\p{M}’.'-]+(?:\s+[\p{L}\p{M}’.'-]+){1,4} is (?:the )?(?:FT|Financial Times)(?:[’']\s*s)? [\p{L}\p{M}\s,&'-]{0,75}\b(?:bureau chief|correspondent|editor|reporter|columnist)[.!]?$/iu;

    const main = document.querySelector('main,[role="main"]');
    const articles = Array.from(document.querySelectorAll("article")).filter(
      (node) => !isExcluded(node) && visible(node),
    );
    const usableTitle = (node) => !node.closest("nav,aside,footer,[role=navigation]") && visible(node);
    const siteTitle = site?.title ? Array.from(document.querySelectorAll(site.title)).find(usableTitle) : null;
    const titleNode = siteTitle
      || Array.from(document.querySelectorAll("article h1")).find(usableTitle)
      || (main && Array.from(main.querySelectorAll("h1")).find(usableTitle))
      || Array.from(document.querySelectorAll("h1")).find(usableTitle);

    const publisher = clean(site?.publisher || ld.publisher || meta("og:site_name") || meta("application-name") || host.replace(/^www\./, "")).slice(0, 72);
    const titleText = clean((titleNode && visibleText(titleNode)) || ld.headline || meta("og:title") || document.title);
    const titleParts = titleText.split(/(\s+(?:\||[-–—])\s+)/);
    const title = titleParts.length > 1 && (titleParts.at(-1) || "").toLowerCase() === publisher.toLowerCase()
      ? titleParts.slice(0, -2).join("") : titleText;
    if (!title || title.length > 500) return fail("文章标题缺失或过长。请确认页面加载完成。");

    const wsjStory = site?.storyContainer ? (titleNode?.closest(site.storyContainer) || null) : null;
    const articleContainer = (titleNode ? closestArticle(titleNode) : null) || wsjStory?.querySelector("article") || null;
    const scope = articleContainer || main || document;

    const deckSelector = '[data-testid="standfirst"],.article__standfirst,.standfirst,.o-topper__standfirst,.topper__standfirst,' +
      '[data-component="subtitle"],.article-deck,.article-subtitle,h3.subtitle,[data-testid="article-summary"],#article-summary' +
      (site?.deck ? "," + site.deck : "");
    const deckNode = Array.from((wsjStory || scope).querySelectorAll(deckSelector)).find(visible);
    const deck = deckNode ? visibleText(deckNode).slice(0, 900) : "";

    const metaAuthor = meta("author") || meta("byl") ||
      (!/^https?:\/\//i.test(meta("article:author")) ? meta("article:author") : "");
    const bylineNode = (wsjStory || scope).querySelector(
      '[rel="author"],[data-testid="article-byline"],[data-testid="byline"],.article__byline,.byline-name',
    );
    const author = clean(ld.author || metaAuthor || (bylineNode ? visibleText(bylineNode) : ""))
      .replace(/^by\s+/i, "").slice(0, 120);

    const extracted = new WeakMap();
    function readBlock(node) {
      if (extracted.has(node)) return extracted.get(node);
      let result;
      if (!node || node.nodeType !== Node.ELEMENT_NODE || typeof node.matches !== "function") return undefined;
      const containingArt = articleContainer ? closestArticle(node) : null;
      if ((!containingArt || containingArt === articleContainer) && !isExcluded(node) && visible(node)) {
        const tag = node.tagName;
        const isListItem = tag === "LI";
        const isQuote = tag === "BLOCKQUOTE";
        const isSimple = SIMPLE_BLOCK_TAGS.has(tag);
        const inQuote = isQuote || Boolean(node.closest("blockquote"));
        if (!(isListItem && inQuote)) {
          const hasNested = !isSimple && Boolean(
            node.querySelector("p," + headings + (isQuote ? ",blockquote" : "") + (isListItem ? ",li" : "")),
          );
          if (isSimple || !hasNested) {
            const text = visibleText(node);
            if (text && text !== title && text !== deck && !boilerplate.test(text) &&
                !promotion.test(text) && !timeLabel.test(text) && !publisherPromo.test(text) && !wallCopy.test(text) &&
                !(site?.filterByline && ftByline.test(text))) {
              const isHeading = tag === "H2" || tag === "H3" || tag === "H4";
              const count = isHeading ? 0 : words(text);
              const linkCount = node.childElementCount === 0
                ? 0
                : Array.from(node.querySelectorAll("a"))
                    .reduce((sum, link) => sum + words(link.textContent || ""), 0);
              const anchorList = (count < 18 && linkCount >= count * 0.7 && linkCount > 0)
                || (linkCount > 24 && linkCount >= count * 0.85);
              const tinyList = isListItem && count < 4;
              if (isHeading || (count > 0 && !anchorList && !tinyList)) {
                const inList = isListItem || Boolean(node.closest("li"));
                let type = "paragraph";
                let bullet = "";
                if (isHeading) {
                  type = "heading";
                } else if (inQuote) {
                  type = "quote";
                } else if (inList) {
                  type = "list_item";
                  const li = isListItem ? node : node.closest("li");
                  const parentList = li?.parentElement;
                  if (parentList?.tagName === "OL") {
                    const idx = Array.from(parentList.children).filter((c) => c.tagName === "LI").indexOf(li);
                    bullet = (idx >= 0 ? idx + 1 : 1) + ".";
                  } else {
                    bullet = "•";
                  }
                }
                result = {
                  type,
                  text,
                  count,
                  keepSeparate: inQuote || inList,
                  bullet,
                  node,
                };
              }
            }
          }
        }
      }
      extracted.set(node, result);
      return result;
    }

    function assembleBlocks(parsedBlocks, roots) {
      const blocks = [];
      const blockNodes = [];
      let totalWords = 0;
      let paragraphCount = 0;
      let substantialWords = 0;
      for (const block of parsedBlocks) {
        if (!block || blocks.at(-1)?.text === block.text) continue;
        blocks.push({
          type: block.type,
          text: block.text,
          ...(block.keepSeparate && { keepSeparate: true }),
          ...(block.bullet && { bullet: block.bullet }),
        });
        blockNodes.push(block.node);
        totalWords += block.count;
        paragraphCount += Number(block.type !== "heading");
        if (block.count >= 16) substantialWords += block.count;
      }
      return { blocks, blockNodes, totalWords, paragraphCount, substantialWords, roots };
    }

    // Hierarchical DOM subtree pruning: skip entire excluded or hidden subtrees at their root
    // instead of descending into ads, sidebars, nav menus, and comment threads.
    function collectPrunedBlocks(root) {
      const parsed = [];
      const walkRoot = root === document ? document.body || document.documentElement : root;
      if (!walkRoot || walkRoot.nodeType !== Node.ELEMENT_NODE) return parsed;
      if (isExcluded(walkRoot.parentElement) || !inheritedVisibility(walkRoot.parentElement).ok) return parsed;

      const stack = [walkRoot];
      while (stack.length > 0) {
        const cur = stack.pop();
        const ex = cur.matches(excluded);
        excludedMap.set(cur, ex);
        if (ex) continue;
        if (!inheritedVisibility(cur).ok) continue;
        if (isBlockElement(cur)) {
          const b = readBlock(cur);
          if (b) parsed.push(b);
        }
        const children = cur.children;
        for (let i = children.length - 1; i >= 0; i--) {
          stack.push(children[i]);
        }
      }
      return parsed;
    }

    function scan(roots) {
      if (roots.length === 0) return assembleBlocks([], roots);
      if (roots.length === 1) {
        return assembleBlocks(collectPrunedBlocks(roots[0]), roots);
      }
      const seen = new Set();
      const nodes = [];
      for (const root of roots) {
        for (const block of collectPrunedBlocks(root)) {
          if (!seen.has(block.node)) {
            seen.add(block.node);
            nodes.push(block.node);
          }
        }
      }
      nodes.sort((a, b) =>
        a === b ? 0 : (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
      return assembleBlocks(nodes.map((n) => extracted.get(n)), roots);
    }

    const enough = (body) => body.totalWords >= 60 && body.substantialWords >= 45 &&
      (body.paragraphCount >= 2 || body.totalWords >= 100);
    const explicitBody = '[itemprop="articleBody"],[data-testid="article-body"],[data-component="article-body"],' +
      '.entry-content,.post-content,.article-content,.article__body,.article-body,.story-content';

    const validRoot = (node) => !isExcluded(node) && (visible(node) || styleOf(node).display === "contents");
    function bodyRoots(selector) {
      const roots = Array.from(scope.querySelectorAll(selector));
      if (scope.matches?.(selector)) roots.unshift(scope);
      return roots.filter(validRoot);
    }

    let found = site?.body ? scan(bodyRoots(site.body)) : null;
    if (!found || !enough(found)) {
      const scopeBlocks = collectPrunedBlocks(scope);
      const scopeRoot = scope === document ? document.documentElement : scope;

      const candidates = new Map(bodyRoots(explicitBody).map((root) => [root, 230]));
      for (const article of (articleContainer ? [articleContainer] : articles.slice(0, 80))) {
        if (!candidates.has(article)) candidates.set(article, articleContainer === article ? 175 : 85);
      }
      if (!articleContainer && main && !candidates.has(main)) candidates.set(main, 25);
      let checkedParas = 0;
      for (const block of scopeBlocks) {
        if (block.node.tagName !== "P") continue;
        if (++checkedParas > 240) break;
        if (block.count < 16) continue;
        let root = block.node.parentElement;
        for (let depth = 0; depth < 4 && root && root !== document.body; depth++, root = root.parentElement) {
          if (!candidates.has(root) && validRoot(root)) candidates.set(root, 0);
          if (root === scope) break;
        }
      }
      let best = -Infinity;
      for (const [root, weight] of candidates) {
        const body = scopeRoot?.contains?.(root)
          ? assembleBlocks(scopeBlocks.filter((b) => root.contains(b.node)), [root])
          : scan([root]);
        if (!enough(body)) continue;
        const score = 64 * Math.log2(body.substantialWords) + weight
          + Math.min(body.paragraphCount, 8) * 5;
        if (score > best) {
          best = score;
          found = body;
        }
      }
    }

    function mayBlockArticle(node) {
      const containingArt = closestArticle(node);
      return !node.closest("nav,footer,figure,aside,.subscribe-widget,.subscription-widget-wrap") &&
        (!containingArt || !articleContainer || containingArt === articleContainer);
    }
    const wallText = Array.from(document.querySelectorAll('h1,h2,h3,p,[role="heading"]'))
      .some((node) => hasWallCopy(node) && mayBlockArticle(node));
    const wallPrompt = !wallText && (!found || found.totalWords < 260) &&
      Array.from(document.querySelectorAll(barrier)).some((node) => {
        if (!mayBlockArticle(node) || !visible(node)) return false;
        return hasWallCopy(node) || (node.matches(wallControls)
          ? isWallControl(node) : Array.from(node.querySelectorAll(wallControls)).some(isWallControl));
      });
    if (wallText || wallPrompt) {
      return fail("页面显示订阅或登录提示。请打开可以阅读全文的文章。");
    }

    if (!found || !enough(found)) {
      return fail("没有读到完整的英文正文。请展开文章，确认加载完成后重试。");
    }
    if (!titleNode && !/^(article|newsarticle)$/i.test(meta("og:type")) && !site?.body && !ld.headline) {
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
            candidate.hostname.replace(/^www\./, "").toLowerCase() === host.replace(/^www\./, "")) {
          sourceUrl = candidate;
        }
      } catch { /* Keep the open page URL when canonical is invalid. */ }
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
      ld.datePublished,
      meta("article:published_time"), meta("parsely-pub-date"), meta("datePublished"), meta("dc.date.issued"),
      site?.dateMeta ? meta(site.dateMeta) : "",
      document.querySelector('time[itemprop="datePublished"],time[data-testid="publication-date"]')?.dateTime,
      (articleContainer || main)?.querySelector("header time[datetime],time[datetime]")?.dateTime,
    ];
    const published = publishedDates.reduce((stamp, value) =>
      stamp || (typeof value === "string" ? value.match(/^\d{4}-\d\d-\d\d(?=$|[T\s])/)?.[0] : "") || "", "");

    function encodeImage(image, { maxBytes = 420000, allowCrop = false } = {}) {
      const nw = image.naturalWidth;
      const nh = image.naturalHeight;
      const tryCanvas = (longest, mime, quality) => {
        const scale = Math.min(1, longest / Math.max(nw, nh));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(nw * scale));
        canvas.height = Math.max(1, Math.round(nh * scale));
        const context = canvas.getContext("2d", { alpha: false });
        context.fillStyle = "white";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        const dataUrl = quality !== undefined ? canvas.toDataURL(mime, quality) : canvas.toDataURL(mime);
        const encoded = dataUrl.split(",")[1] || "";
        if (encoded && encoded.length <= maxBytes && dataUrl.startsWith("data:" + mime)) {
          return { data: encoded, mime };
        }
        return null;
      };
      try {
        if (Math.max(nw, nh) <= 1000) {
          const png = tryCanvas(1000, "image/png");
          if (png && png.data.length <= 200000) return png;
        }
        for (const [longest, quality] of [[1400, 0.86], [1100, 0.82], [820, 0.78]]) {
          const jpg = tryCanvas(longest, "image/jpeg", quality);
          if (jpg) return jpg;
        }
      } catch {
        if (!allowCrop) return null;
        const rect = image.getBoundingClientRect();
        if (window.innerWidth > 0 && window.innerHeight > 0 &&
            rect.left >= 0 && rect.top >= 0 && rect.right <= window.innerWidth && rect.bottom <= window.innerHeight &&
            !document.fullscreenElement && typeof document.elementFromPoint === "function") {
          const unobstructed = [[.04, .04], [.96, .04], [.5, .5], [.04, .96], [.96, .96]]
            .every(([x, y]) => document.elementFromPoint(rect.x + rect.width * x, rect.y + rect.height * y) === image);
          if (unobstructed) {
            return {
              crop: {
                x: rect.x / window.innerWidth, y: rect.y / window.innerHeight,
                width: rect.width / window.innerWidth, height: rect.height / window.innerHeight,
              },
            };
          }
        }
      }
      return null;
    }

    function collectImages() {
      const imageScope = wsjStory || scope;
      const images = Array.from(imageScope.querySelectorAll("img"));
      const mainImage = Array.from(document.querySelectorAll(
        'meta[property="og:image"],meta[property="og:image:secure_url"]',
      )).map((node) => node.content?.trim()).filter(Boolean);
      const candidates = [];
      for (const [index, image] of images.entries()) {
        const imgArticle = articleContainer ? closestArticle(image) : null;
        if (!image.complete || image.naturalWidth < 300 || image.naturalHeight < 140 || !visible(image) ||
            image.closest("nav,aside,footer,button,[data-ad-unit],[data-type=video],[class*=recommendation],[class*=avatar]") ||
            (imgArticle && imgArticle !== articleContainer)) continue;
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
        const caption = captionNode && visible(captionNode) ? visibleText(captionNode).slice(0, 240) : "";
        const isOg = mainImage.includes(address);
        const isHeader = Boolean(image.closest('header,.article-header,[class*="lede"],[class*="lead-image"]'));
        const score = (isOg ? 260 : 0) + (isHeader ? 160 : 0) + Math.min(renderedWidth, 700) / 5 - index * 8;
        candidates.push({ image, address, figure: figure || image, caption, score, index });
      }

      let lead = null;
      let leadAddress = "";
      let leadNode = null;
      for (const item of [...candidates].sort((a, b) => b.score - a.score).slice(0, 2)) {
        const encoded = encodeImage(item.image, { maxBytes: 420000, allowCrop: true });
        if (encoded) {
          lead = { ...encoded, caption: item.caption };
          leadAddress = item.address;
          leadNode = item.image;
          break;
        }
      }

      const blocks = [...found.blocks];
      if (candidates.length > (lead ? 1 : 0) && found.blockNodes.length > 0 && typeof Node !== "undefined") {
        const inlineEntries = [];
        const seenAddr = new Set(leadAddress ? [leadAddress] : []);
        for (const item of candidates) {
          if (inlineEntries.length >= 3) break;
          if (item.image === leadNode || seenAddr.has(item.address)) continue;
          if (item.image.closest("header,.article-header")) continue;
          const firstNode = found.blockNodes[0];
          if (!(firstNode.compareDocumentPosition(item.figure) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
          const encoded = encodeImage(item.image, { maxBytes: 340000, allowCrop: false });
          if (!encoded?.data) continue;
          seenAddr.add(item.address);
          let insertAt = found.blockNodes.length;
          for (let i = 0; i < found.blockNodes.length; i++) {
            if (item.figure.compareDocumentPosition(found.blockNodes[i]) & Node.DOCUMENT_POSITION_FOLLOWING) {
              insertAt = i;
              break;
            }
          }
          inlineEntries.push({
            insertAt,
            block: { type: "figure", data: encoded.data, mime: encoded.mime, caption: item.caption },
          });
        }
        for (const entry of inlineEntries.sort((a, b) => b.insertAt - a.insertAt)) {
          blocks.splice(entry.insertAt, 0, entry.block);
        }
      }
      return { lead, blocks };
    }

    let lead = null;
    let blocks = [...found.blocks];
    try {
      const collected = collectImages();
      lead = collected.lead;
      blocks = collected.blocks;
    } catch { /* Never let image capture failure prevent article text extraction. */ }
    return {
      ok: true,
      article: {
        title,
        deck,
        publisher,
        author,
        section: clean(ld.section || meta("article:section")).slice(0, 70),
        date: published,
        url: sourceUrl.href,
        blocks,
      },
      words: found.totalWords,
      ...(lead && { lead }),
    };
  } catch (error) {
    const detail = error && typeof error === "object"
      ? [error.name, error.message].filter(Boolean).join(": ")
      : String(error || "");
    return fail(detail ? "读取文章失败（" + detail.slice(0, 140) + "）" : "未能读取文章，请刷新页面后重试。");
  }
}
