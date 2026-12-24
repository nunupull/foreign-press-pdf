// Lightweight, zero-dependency DOM subset for deterministic unit testing and 10x-scale
// benchmarking of extension/extract.js in Node.js (CI & local).

export const NodeConsts = {
  ELEMENT_NODE: 1,
  TEXT_NODE: 3,
  DOCUMENT_POSITION_PRECEDING: 2,
  DOCUMENT_POSITION_FOLLOWING: 4,
  DOCUMENT_POSITION_CONTAINS: 8,
  DOCUMENT_POSITION_CONTAINED_BY: 16,
};

export const NodeFilterConsts = {
  SHOW_ELEMENT: 1,
  SHOW_TEXT: 4,
  FILTER_ACCEPT: 1,
  FILTER_REJECT: 2,
  FILTER_SKIP: 3,
};

function splitTopLevelCommas(selector) {
  const parts = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i];
    if (quote) {
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "[" || ch === "(") depth++;
    else if (ch === "]" || ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      const piece = selector.slice(start, i).trim();
      if (piece) parts.push(piece);
      start = i + 1;
    }
  }
  const tail = selector.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function splitCombinators(branch) {
  const tokens = [];
  let depth = 0;
  let quote = "";
  let cur = "";
  for (let i = 0; i < branch.length; i++) {
    const ch = branch[i];
    if (quote) {
      cur += ch;
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === "[" || ch === "(") {
      depth++;
      cur += ch;
    } else if (ch === "]" || ch === ")") {
      depth = Math.max(0, depth - 1);
      cur += ch;
    } else if (/\s/.test(ch) && depth === 0) {
      if (cur) {
        tokens.push(cur);
        cur = "";
      }
    } else {
      cur += ch;
    }
  }
  if (cur) tokens.push(cur);
  return tokens;
}

function parseCompound(compound) {
  let rest = compound.trim();
  let hasSub = null;
  const hasIdx = rest.indexOf(":has(");
  if (hasIdx !== -1 && rest.endsWith(")")) {
    hasSub = rest.slice(hasIdx + 5, -1);
    rest = rest.slice(0, hasIdx);
  }
  const attrs = [];
  rest = rest.replace(/\[([^\]]+)\]/g, (_, inner) => {
    const m = /^([A-Za-z0-9_:-]+)(?:([*^$]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+)))?$/.exec(inner.trim());
    if (m) {
      attrs.push({
        name: m[1].toLowerCase(),
        op: m[2] || "",
        val: m[3] ?? m[4] ?? m[5] ?? "",
      });
    }
    return "";
  });
  let tag = "";
  let id = "";
  const classes = [];
  const tokenRe = /^([A-Za-z][A-Za-z0-9-]*)|#([A-Za-z0-9_-]+)|\.([A-Za-z0-9_-]+)/g;
  let m;
  while ((m = tokenRe.exec(rest)) !== null) {
    if (m[1]) tag = m[1].toUpperCase();
    else if (m[2]) id = m[2];
    else if (m[3]) classes.push(m[3]);
  }
  return { tag, id, classes, attrs, hasSub };
}

const selectorCache = new Map();
function compileSelector(selector) {
  let compiled = selectorCache.get(selector);
  if (compiled) return compiled;
  compiled = splitTopLevelCommas(selector).map((branch) =>
    splitCombinators(branch).map(parseCompound),
  );
  selectorCache.set(selector, compiled);
  return compiled;
}

function matchCompound(el, spec) {
  if (!el || el.nodeType !== 1) return false;
  if (spec.tag && el.tagName !== spec.tag) return false;
  if (spec.id && el.id !== spec.id) return false;
  for (const cls of spec.classes) {
    if (!el._classList.has(cls)) return false;
  }
  for (const attr of spec.attrs) {
    const actual = el._attrs.get(attr.name);
    if (!attr.op) {
      if (actual === undefined) return false;
    } else if (actual === undefined) {
      return false;
    } else if (attr.op === "=" && actual !== attr.val) {
      return false;
    } else if (attr.op === "^=" && !actual.startsWith(attr.val)) {
      return false;
    } else if (attr.op === "$=" && !actual.endsWith(attr.val)) {
      return false;
    } else if (attr.op === "*=" && !actual.includes(attr.val)) {
      return false;
    }
  }
  if (spec.hasSub && !el.querySelector(spec.hasSub)) return false;
  return true;
}

function matchChain(el, chain) {
  if (!matchCompound(el, chain[chain.length - 1])) return false;
  let cur = el.parentElement;
  for (let i = chain.length - 2; i >= 0; i--) {
    while (cur && !matchCompound(cur, chain[i])) {
      cur = cur.parentElement;
    }
    if (!cur) return false;
    cur = cur.parentElement;
  }
  return true;
}

export class MiniText {
  constructor(text) {
    this.nodeType = 3;
    this.nodeValue = String(text);
    this.parentElement = null;
    this._order = 0;
  }
  get textContent() {
    return this.nodeValue;
  }
}

export class MiniElement {
  constructor(tagName, attrs = {}, style = {}, rect = { x: 0, y: 0, width: 680, height: 48, left: 0, top: 0, right: 680, bottom: 48 }) {
    this.nodeType = 1;
    this.tagName = tagName.toUpperCase();
    this.parentElement = null;
    this.childNodes = [];
    this.children = [];
    this._attrs = new Map();
    this._classList = new Set();
    this.id = "";
    this.className = "";
    this._order = 0;
    this._endOrder = 0;
    this._rect = rect;
    this._style = {
      display: this.tagName === "SPAN" || this.tagName === "A" || this.tagName === "STRONG" || this.tagName === "EM" ? "inline" : "block",
      visibility: "visible",
      opacity: "1",
      contentVisibility: "visible",
      clip: "auto",
      clipPath: "none",
      maskImage: "none",
      overflowY: "visible",
      ...style,
    };
    this.scrollHeight = rect.height;
    this.clientHeight = rect.height;

    for (const [k, v] of Object.entries(attrs)) {
      this.setAttribute(k, v);
    }
  }

  setAttribute(name, value) {
    const key = name.toLowerCase();
    const str = String(value);
    this._attrs.set(key, str);
    if (key === "id") this.id = str;
    if (key === "class") {
      this.className = str;
      this._classList = new Set(str.split(/\s+/).filter(Boolean));
    }
    if (key === "content") this.content = str;
    if (key === "href") this.href = str;
    if (key === "datetime") this.dateTime = str;
    if (key === "src") {
      this.src = str;
      this.currentSrc = str;
    }
  }

  getAttribute(name) {
    const val = this._attrs.get(String(name).toLowerCase());
    return val === undefined ? null : val;
  }

  get childElementCount() {
    return this.children.length;
  }

  get firstElementChild() {
    return this.children[0] || null;
  }

  append(...items) {
    for (const item of items) {
      const node = typeof item === "string" ? new MiniText(item) : item;
      node.parentElement = this;
      this.childNodes.push(node);
      if (node.nodeType === 1) this.children.push(node);
    }
    return this;
  }

  get textContent() {
    if (this.childNodes.length === 0) return "";
    if (this.childNodes.length === 1 && this.childNodes[0].nodeType === 3) {
      return this.childNodes[0].nodeValue;
    }
    let out = "";
    for (const child of this.childNodes) out += child.textContent;
    return out;
  }

  getBoundingClientRect() {
    return this._rect;
  }

  matches(selector) {
    if (!selector) return false;
    const branches = compileSelector(selector);
    for (let i = 0; i < branches.length; i++) {
      if (matchChain(this, branches[i])) return true;
    }
    return false;
  }

  closest(selector) {
    if (!selector) return null;
    for (let cur = this; cur && cur.nodeType === 1; cur = cur.parentElement) {
      if (cur.matches(selector)) return cur;
    }
    return null;
  }

  querySelector(selector) {
    if (!selector) return null;
    const branches = compileSelector(selector);
    const stack = [];
    for (let i = this.children.length - 1; i >= 0; i--) stack.push(this.children[i]);
    while (stack.length > 0) {
      const cur = stack.pop();
      for (let b = 0; b < branches.length; b++) {
        if (matchChain(cur, branches[b])) return cur;
      }
      for (let i = cur.children.length - 1; i >= 0; i--) stack.push(cur.children[i]);
    }
    return null;
  }

  querySelectorAll(selector) {
    if (!selector) return [];
    const branches = compileSelector(selector);
    const out = [];
    const stack = [];
    for (let i = this.children.length - 1; i >= 0; i--) stack.push(this.children[i]);
    while (stack.length > 0) {
      const cur = stack.pop();
      for (let b = 0; b < branches.length; b++) {
        if (matchChain(cur, branches[b])) {
          out.push(cur);
          break;
        }
      }
      for (let i = cur.children.length - 1; i >= 0; i--) stack.push(cur.children[i]);
    }
    return out;
  }

  compareDocumentPosition(other) {
    if (this === other) return 0;
    let mask = 0;
    if (this._order < other._order) {
      mask |= NodeConsts.DOCUMENT_POSITION_FOLLOWING;
      if (other._order <= this._endOrder) mask |= NodeConsts.DOCUMENT_POSITION_CONTAINED_BY;
    } else {
      mask |= NodeConsts.DOCUMENT_POSITION_PRECEDING;
      if (this._order <= other._endOrder) mask |= NodeConsts.DOCUMENT_POSITION_CONTAINS;
    }
    return mask;
  }

  contains(other) {
    if (!other) return false;
    if (other === this) return true;
    return other._order > this._order && other._order <= this._endOrder;
  }
}

export class MiniDocument {
  constructor(title = "") {
    this.title = title;
    this.fullscreenElement = null;
    this.documentElement = new MiniElement("html");
    this.head = new MiniElement("head");
    this.body = new MiniElement("body");
    this.documentElement.append(this.head, this.body);
  }

  indexTree() {
    let counter = 0;
    const visit = (node) => {
      node._order = ++counter;
      if (node.nodeType === 1) {
        for (const child of node.childNodes) visit(child);
      }
      node._endOrder = counter;
    };
    visit(this.documentElement);
    this._indexed = true;
    return counter;
  }

  querySelector(sel) {
    return this.documentElement.querySelector(sel);
  }

  querySelectorAll(sel) {
    return this.documentElement.querySelectorAll(sel);
  }

  createElement(tag) {
    return new MiniElement(tag);
  }

  createTreeWalker(root, whatToShow, filter) {
    const accept = (node) => {
      const bit = node.nodeType === 1 ? 1 : node.nodeType === 3 ? 4 : 0;
      if (!(whatToShow & bit)) return NodeFilterConsts.FILTER_SKIP;
      if (!filter) return NodeFilterConsts.FILTER_ACCEPT;
      return typeof filter === "function" ? filter(node) : filter.acceptNode(node);
    };
    const accepted = [];
    const walk = (node) => {
      for (const child of node.childNodes) {
        const res = accept(child);
        if (res === NodeFilterConsts.FILTER_REJECT) continue;
        if (res === NodeFilterConsts.FILTER_ACCEPT) accepted.push(child);
        if (child.nodeType === 1) walk(child);
      }
    };
    walk(root);
    let idx = -1;
    return {
      nextNode() {
        idx += 1;
        return idx < accepted.length ? accepted[idx] : null;
      },
    };
  }
}

export function withMiniDom(doc, url, fn) {
  if (!doc._indexed) doc.indexTree();
  const prev = {
    document: globalThis.document,
    window: globalThis.window,
    location: globalThis.location,
    Node: globalThis.Node,
    NodeFilter: globalThis.NodeFilter,
    getComputedStyle: globalThis.getComputedStyle,
  };
  globalThis.document = doc;
  globalThis.window = { innerWidth: 1280, innerHeight: 900 };
  globalThis.location = { href: url };
  globalThis.Node = NodeConsts;
  globalThis.NodeFilter = NodeFilterConsts;
  globalThis.getComputedStyle = (el) => el._style;
  try {
    return fn();
  } finally {
    globalThis.document = prev.document;
    globalThis.window = prev.window;
    globalThis.location = prev.location;
    globalThis.Node = prev.Node;
    globalThis.NodeFilter = prev.NodeFilter;
    globalThis.getComputedStyle = prev.getComputedStyle;
  }
}
