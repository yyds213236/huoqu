export function captureDocument({ includeImages = true } = {}) {
  const skipped = [
    "script", "style", "noscript", "template", "iframe", "object", "embed", "canvas", "svg",
    "nav", "aside", "footer", "form", "input", "textarea", "select", "button", "dialog", "audio", "video",
    "[hidden]", "[inert]", '[aria-hidden="true"]', '[contenteditable]:not([contenteditable="false"])',
    '[role="navigation"]', '[role="complementary"]', '[role="contentinfo"]', '[role="banner"]',
    '[role="dialog"]', '[role="alertdialog"]', '[role="textbox"]',
  ].join(",");
  const blockElements = new Set([
    "ADDRESS", "ARTICLE", "DD", "DIV", "DL", "DT", "FIGCAPTION", "FIGURE", "HEADER", "HGROUP", "MAIN", "P", "SECTION", "SUMMARY", "TABLE", "TR",
  ]);
  const hidden = new WeakMap();
  const headingPattern = /^H([1-6])$/;
  const layoutSpace = /[\t\n\f\r \u00a0]+/g;
  const clean = (value) => (value || "").replace(layoutSpace, " ").trim();

  function isHidden(node) {
    if (!hidden.has(node)) {
      const parent = node.parentElement;
      const ignored = node.matches(skipped)
        || (node.tagName === "HEADER" && parent === document.body)
        || (parent?.tagName === "DETAILS" && !parent.open && node.tagName !== "SUMMARY");
      const style = ignored ? null : getComputedStyle(node);
      hidden.set(node, ignored || style.display === "none" || style.visibility === "hidden"
        || style.visibility === "collapse" || style.contentVisibility === "hidden" || style.opacity === "0");
    }
    return hidden.get(node);
  }

  function isVisible(node) {
    for (let element = node; element; element = element.parentElement) {
      if (isHidden(element)) return false;
    }
    return true;
  }

  function safeUrl(value) {
    if (!value?.trim()) return "";
    try {
      const url = new URL(value, document.baseURI);
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.href.length > 16384) return "";
      return url.href;
    } catch {
      return "";
    }
  }

  function meaningfulRoot(node, multiplier) {
    if (!isVisible(node)) return 0;
    let letters = 0;
    let linkedLetters = 0;
    let paragraphs = 0;
    let visited = 0;
    const pending = [[node, false]];
    while (pending.length && visited < 1400 && letters < 16000) {
      const [child, inLink] = pending.pop();
      visited += 1;
      if (child.nodeType === Node.TEXT_NODE) {
        const length = clean(child.nodeValue).length;
        letters += length;
        if (inLink) linkedLetters += length;
      } else if (child.nodeType === Node.ELEMENT_NODE && !isHidden(child)) {
        if (child.tagName === "P") paragraphs += 1;
        const linked = inLink || child.tagName === "A";
        for (let descendant = child.lastChild; descendant; descendant = descendant.previousSibling) {
          pending.push([descendant, linked]);
        }
      }
    }
    return (letters - linkedLetters * 0.48 + Math.min(paragraphs * 18, letters / 2)) * multiplier;
  }

  function findRoot() {
    const body = document.body;
    if (!body) return document.documentElement;
    const semantic = Array.from(document.querySelectorAll('article, main, [role="main"], [itemprop="articleBody"]')).slice(0, 45);
    let best = body;
    let bestScore = 0;
    for (const node of semantic) {
      const article = node.matches('article, [itemprop="articleBody"]');
      const score = meaningfulRoot(node, article ? 1.23 : 1);
      if (score > bestScore) [best, bestScore] = [node, score];
    }
    if (bestScore >= 70) return best;

    const candidates = new Set([body, ...body.children]);
    for (const node of Array.from(body.querySelectorAll('p, h1, h2, [role="list"]')).slice(0, 100)) {
      if (node.parentElement) candidates.add(node.parentElement);
      if (node.parentElement?.parentElement) candidates.add(node.parentElement.parentElement);
    }
    for (const node of Array.from(candidates).slice(0, 80)) {
      if (node === document.documentElement) continue;
      const score = meaningfulRoot(node, node === body ? 0.78 : 1);
      if (score > bestScore) [best, bestScore] = [node, score];
    }
    return best;
  }

  function metadata(keys) {
    for (const key of keys) {
      const value = document.querySelector(`meta[property="${key}"], meta[name="${key}"]`)?.content;
      if (clean(value)) return clean(value);
    }
    return "";
  }

  function nodeText(node, range) {
    const value = node.nodeValue || "";
    if (!range) return value;
    const start = range.startContainer === node ? range.startOffset : 0;
    const end = range.endContainer === node ? range.endOffset : value.length;
    return value.slice(start, end);
  }

  function rawText(node, range) {
    if (range && !range.intersectsNode(node)) return "";
    if (node.nodeType === Node.TEXT_NODE) return nodeText(node, range);
    if (node.nodeType !== Node.ELEMENT_NODE || isHidden(node)) return "";
    if (node.tagName === "BR") return "\n";
    return Array.from(node.childNodes, (child) => rawText(child, range)).join("");
  }

  function escapeText(value) {
    return value.replace(/&/g, "&amp;").replace(/[\\`*_[\]<>]/g, "\\$&");
  }

  function block(value) {
    return value.trim() ? `\n\n${value.trim()}\n\n` : "";
  }

  function marked(value, marker) {
    const middle = value.trim();
    if (!middle) return value;
    return `${value.match(/^\s*/)[0]}${marker}${middle}${marker}${value.match(/\s*$/)[0]}`;
  }

  function ticks(value, minimum = 1) {
    const longest = (value.match(/`+/g) || []).reduce((length, run) => Math.max(length, run.length), 0);
    return "`".repeat(Math.max(minimum, longest + 1));
  }

  function renderChildren(node, context) {
    return Array.from(node.childNodes, (child) => render(child, context)).join("");
  }

  function renderList(node, context) {
    const ordered = node.tagName === "OL";
    const items = Array.from(node.children).filter((item) => item.tagName === "LI" && !isHidden(item));
    const reversed = ordered && node.reversed;
    let index = reversed && !node.hasAttribute("start") ? items.length : ordered ? node.start : 0;
    const lines = [];
    for (const item of items) {
      if (ordered && item.hasAttribute("value")) index = item.value;
      const marker = ordered ? `${index}. ` : "- ";
      index += reversed ? -1 : 1;
      if (context.range && !context.range.intersectsNode(item)) continue;
      const content = finish(renderChildren(item, context));
      if (!content) continue;
      const [first, ...rest] = content.split("\n");
      lines.push([marker + first, ...rest.map((line) => line ? " ".repeat(marker.length) + line : "")].join("\n"));
    }
    return block(lines.join("\n"));
  }

  function renderImage(node, context) {
    if (!includeImages) return "";
    const width = node.naturalWidth || Number(node.getAttribute("width"));
    const height = node.naturalHeight || Number(node.getAttribute("height"));
    if (width > 0 && width <= 2 && height > 0 && height <= 2) return "";
    const sources = [node.getAttribute("data-src"), node.getAttribute("data-original"), node.currentSrc, node.getAttribute("src")];
    const url = sources.map(safeUrl).find(Boolean);
    if (!url) return "";
    context.images.count += 1;
    const caption = escapeText(clean(node.alt || node.title));
    return `![${caption}](<${url}>)`;
  }

  function render(node, context) {
    const { range, inline } = context;
    if (range && !range.intersectsNode(node)) return "";
    if (node.nodeType === Node.TEXT_NODE) return escapeText(nodeText(node, range).replace(layoutSpace, " "));
    if (node.nodeType !== Node.ELEMENT_NODE || isHidden(node)) return "";
    const { tagName: tag } = node;
    if (tag === "IMG") return renderImage(node, context);
    if (tag === "BR") return inline ? " " : "  \n";
    if (tag === "HR") return inline ? " " : block("---");
    if (tag === "UL" || tag === "OL") return inline ? renderChildren(node, context) : renderList(node, context);
    if (tag === "TR") {
      const row = Array.from(node.cells, (cell) => render(cell, { ...context, inline: true }).trim()).filter(Boolean).join(" | ");
      return inline ? ` ${row} ` : block(row);
    }
    if (tag === "CODE" || tag === "PRE") {
      const raw = rawText(node, range).replace(/\r\n?/g, "\n");
      if (!raw.trim()) return "";
      if (tag === "PRE" && !inline) {
        const fence = ticks(raw, 3);
        const className = node.querySelector("code")?.className || "";
        const language = /(?:^|\s)language-([\w+-]{1,32})(?:\s|$)/.exec(className)?.[1] || "";
        return block(`${fence}${language}\n${raw.replace(/\n$/, "")}\n${fence}`);
      }
      const code = raw.replace(/\n/g, " ");
      const fence = ticks(code);
      const padded = /^`|`$|^ .* $/.test(code) ? ` ${code} ` : code;
      return `${fence}${padded}${fence}`;
    }
    if (tag === "A") {
      const label = renderChildren(node, { ...context, inline: true });
      const url = safeUrl(node.getAttribute("href"));
      if (!url || !label.trim()) return label;
      return `${label.match(/^\s*/)[0]}[${label.trim()}](<${url}>)${label.match(/\s*$/)[0]}`;
    }

    const content = renderChildren(node, context);
    const heading = headingPattern.exec(tag);
    if (heading && content.trim()) return inline ? ` ${content} ` : block(`${"#".repeat(Number(heading[1]))} ${content.trim()}`);
    if (tag === "STRONG" || tag === "B") return marked(content, "**");
    if (tag === "EM" || tag === "I") return marked(content, "*");
    if (tag === "DEL" || tag === "S") return marked(content, "~~");
    if (tag === "BLOCKQUOTE" && !inline) {
      const quote = finish(content);
      return quote ? block(quote.split("\n").map((line) => line ? `> ${line}` : ">").join("\n")) : "";
    }
    if (blockElements.has(tag)) return inline ? ` ${content} ` : block(content);
    return content;
  }

  function finish(value) {
    const output = [];
    let fence = 0;
    for (const line of value.trim().split("\n")) {
      const marker = /^\s*(`{3,})([^`]*)$/.exec(line);
      if (!fence && marker) fence = marker[1].length;
      else if (fence && marker?.[1].length === fence && !marker[2].trim()) fence = 0;
      if (fence || line.trim() || output.at(-1)?.trim()) output.push(line.trim() || fence ? line : "");
    }
    return output.join("\n").trim();
  }

  function selectedText() {
    const selected = window.getSelection();
    if (!selected || selected.isCollapsed) return "";
    const parts = [];
    for (let index = 0; index < selected.rangeCount; index += 1) {
      const range = selected.getRangeAt(index);
      const ancestor = range.commonAncestorContainer;
      let root = ancestor.nodeType === Node.ELEMENT_NODE ? ancestor : ancestor.parentElement;
      if (!root || !isVisible(root)) continue;
      while (root.parentElement && !blockElements.has(root.tagName) && !headingPattern.test(root.tagName)
        && !["BODY", "PRE", "BLOCKQUOTE", "LI"].includes(root.tagName)) root = root.parentElement;
      parts.push(render(root, { range, inline: false, images: { count: 0 } }));
    }
    return finish(parts.join("\n\n"));
  }

  const root = findRoot();
  const heading = Array.from(root?.querySelectorAll("h1") || []).find(isVisible);
  const authorNode = Array.from(root?.querySelectorAll('[rel~="author"], [itemprop="author"] [itemprop="name"], [itemprop="author"]') || []).find(isVisible);
  const images = { count: 0 };
  const content = root ? finish(render(root, { range: null, inline: false, images })) : "";
  const titleBlock = heading ? finish(render(heading, { range: null, inline: false, images: { count: 0 } })) : "";
  const repeatsTitle = titleBlock && (content === titleBlock || content.startsWith(titleBlock + "\n\n"));
  const article = repeatsTitle ? content.slice(titleBlock.length).trimStart() : content;
  return {
    title: clean(heading ? rawText(heading, null) : "") || metadata(["og:title", "twitter:title"]) || clean(document.title),
    url: safeUrl(location.href),
    article,
    selection: selectedText(),
    author: metadata(["author", "byl", "parsely-author"]) || clean(authorNode ? rawText(authorNode, null) : ""),
    description: metadata(["description", "og:description", "twitter:description"]),
    imageCount: images.count,
  };
}
