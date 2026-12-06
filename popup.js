import { captureDocument } from "./capture.js";
import { readSettings, saveSettings, listNotes, saveNote, deleteNote, toMarkdown, fileNameFor } from "./notebook.js";

const paths = {
  settings: "M4 7h6m4 0h6M4 17h10m4 0h2M10 4v6m4-6v6m0 4v6m4-6v6",
  page: "M6 3h9l4 4v14H6zM14 3v5h5m-9 4h5m-5 4h5",
  selection: "M4 9V5h4m8 0h4v4m0 6v4h-4M8 19H4v-4m5-5h6m-6 4h6",
  refresh: "M20 11a8 8 0 0 0-14-5L4 9m0-5v5h5m-5 4a8 8 0 0 0 14 5l2-3m0 5v-5h-5",
  link: "M10 13a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-2 2m3 5a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l2-2",
  bookmark: "M6 4h12v17l-6-4-6 4z",
  copy: "M9 8h11v12H9zM15 8V4H4v12h5",
  download: "M12 3v12m-4-4 4 4 4-4M5 15v5h14v-5",
  more: "M5 12h.01m7 0h.01m7 0h.01",
  external: "M14 4h6v6m0-6-9 9m7 0v7H4V6h7",
  trash: "M4 7h16M9 4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5",
};

function icon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", name === "more" ? "3" : "1.65");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", paths[name]);
  svg.append(path);
  return svg;
}

for (const target of document.querySelectorAll("[data-icon]")) {
  target.append(icon(target.dataset.icon));
}

const el = (id) => document.getElementById(id);
const titleField = el("note-title");
const bodyField = el("note-body");
const preview = el("note-preview");
const source = el("note-source");
const message = el("capture-message");
const feedback = el("feedback");
const exportMenu = el("export-menu");
const count = new Intl.NumberFormat("zh-CN");
const date = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric", hour: "2-digit", minute: "2-digit" });
const views = ["compose", "library", "settings"];

let settings = { vault: "", folder: "摘录", includeImages: true, includeSource: true };
let draft = { url: "", author: "", capturedAt: new Date().toISOString() };
let capture = null;
let mode = "article";
let buffers = {};
let activeView = "compose";
let showingPreview = false;
let loading = false;
let writing = false;
let dirty = false;
let feedbackTimer;

function element(tag, content, className) {
  const node = document.createElement(tag);
  if (content) node.textContent = content;
  if (className) node.className = className;
  return node;
}

function httpUrl(value) {
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

function status(text, error = false) {
  window.clearTimeout(feedbackTimer);
  feedback.textContent = text;
  feedback.dataset.tone = error ? "error" : "normal";
  feedback.hidden = !text;
  if (!error && text) feedbackTimer = window.setTimeout(() => { feedback.hidden = true; }, 4500);
}

function captureStatus(text) {
  message.textContent = text;
  message.hidden = !text;
}

function currentNote() {
  return { ...draft, title: titleField.value, body: bodyField.value };
}

function updateControls() {
  const hasContents = Boolean(titleField.value.trim() || bodyField.value.trim());
  const canExport = hasContents && !loading;
  el("article-mode").disabled = loading || !capture;
  el("selection-mode").disabled = loading || !capture?.selection?.trim();
  el("refresh-capture").disabled = loading;
  el("article-mode").setAttribute("aria-pressed", String(Boolean(capture) && mode === "article"));
  el("selection-mode").setAttribute("aria-pressed", String(Boolean(capture) && mode === "selection"));
  el("save-note").disabled = !canExport || writing;
  el("copy-note").disabled = !canExport;
  el("download-note").disabled = !canExport;
  el("obsidian-note").disabled = !canExport;
  el("save-label").textContent = draft.id ? "更新摘录" : "存入摘录";
}

function updateText() {
  el("body-count").textContent = count.format([...bodyField.value.replace(/\s/gu, "")].length) + " 字符";
  if (showingPreview) renderPreview(bodyField.value);
  updateControls();
}

function renderSource(label) {
  const url = httpUrl(draft.url);
  source.textContent = label || (url ? url.hostname : "手动摘录");
  source.title = url?.href || "";
}

function changePreview(next) {
  showingPreview = next;
  el("edit-mode").setAttribute("aria-pressed", String(!next));
  el("preview-mode").setAttribute("aria-pressed", String(next));
  bodyField.hidden = next;
  preview.hidden = !next;
  if (next) renderPreview(bodyField.value);
}

function selectMode(next) {
  if (!capture || next === mode || (next === "selection" && !capture.selection?.trim())) return;
  buffers[mode] = bodyField.value;
  bodyField.value = buffers[next];
  mode = next;
  updateText();
}

async function refreshCapture(checkEdits = true) {
  if (loading || writing) return;
  if (checkEdits && dirty && !window.confirm("重新获取会替换当前编辑内容，继续吗？")) return;
  loading = true;
  titleField.readOnly = bodyField.readOnly = true;
  captureStatus("正在获取网页内容…");
  updateControls();
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id === undefined) throw new Error("No active tab");
    const [injection] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: captureDocument,
      args: [{ includeImages: settings.includeImages }],
    });
    const result = injection?.result;
    if (!result) throw new Error("No capture result");
    capture = result;
    buffers = { article: result.article || "", selection: result.selection || "" };
    mode = buffers.selection.trim() ? "selection" : "article";
    draft = {
      url: httpUrl(result.url)?.href || "",
      author: result.author || "",
      capturedAt: new Date().toISOString(),
    };
    titleField.value = result.title || "";
    bodyField.value = buffers[mode];
    dirty = false;
    changePreview(false);
    renderSource();
    captureStatus(bodyField.value.trim() ? "" : "这个页面没有可提取的正文，可以选中文字后重新获取。");
  } catch {
    if (!capture && !draft.id) renderSource();
    captureStatus("此页面暂无法读取。可以打开普通网页后重新获取，或在这里手动编辑。");
  } finally {
    loading = false;
    titleField.readOnly = bodyField.readOnly = false;
    updateText();
  }
}

function loadNote(note) {
  if (loading || writing) return;
  if (dirty && !window.confirm("打开另一条摘录会替换当前编辑内容，继续吗？")) return;
  capture = null;
  buffers = {};
  draft = { id: note.id, url: note.url, author: note.author, capturedAt: note.capturedAt };
  titleField.value = note.title;
  bodyField.value = note.body;
  dirty = false;
  renderSource();
  captureStatus("");
  changePreview(false);
  selectView("compose");
  updateText();
}

async function showLibrary() {
  const list = el("note-list");
  const data = await listNotes();
  el("library-meta").textContent = data.length ? data.length + " 条摘录 · 保存在当前浏览器" : "保存在当前浏览器";
  if (!data.length) {
    list.replaceChildren(element("p", "暂无摘录。在编辑页点「存入摘录」，下次还能继续改。", "empty-message"));
    return;
  }
  list.replaceChildren(...data.map((note) => {
    const row = element("div", null, "note-row");
    const open = element("button", null, "note-open");
    open.type = "button";
    const domain = httpUrl(note.url)?.hostname;
    const updated = note.updatedAt ? date.format(new Date(note.updatedAt)) : "";
    open.append(element("strong", note.title), element("small", [domain, updated].filter(Boolean).join(" · ")));
    open.addEventListener("click", () => loadNote(note));

    const remove = element("button", null, "icon-button delete-note");
    remove.type = "button";
    remove.setAttribute("aria-label", "删除摘录 " + note.title);
    remove.title = "删除摘录";
    remove.append(icon("trash"));
    remove.addEventListener("click", async () => {
      if (!window.confirm("删除摘录「" + note.title + "」？")) return;
      try {
        await deleteNote(note.id);
        if (draft.id === note.id) {
          delete draft.id;
          updateControls();
        }
        await showLibrary();
        status("摘录已删除");
      } catch {
        status("删除失败，请再试一次。", true);
      }
    });
    row.append(open, remove);
    return row;
  }));
}

function selectView(view) {
  activeView = view;
  for (const name of views) el(name + "-view").hidden = name !== view;
  for (const button of document.querySelectorAll("[data-view]")) {
    if (button.dataset.view === view) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  el("compose-actions").hidden = view !== "compose";
  exportMenu.open = false;
  status("");
  el("viewport").scrollTop = 0;
  if (view === "library") {
    showLibrary().catch(() => status("无法读取摘录，请再试一次。", true));
  }
}

function showSettings() {
  el("vault-name").value = settings.vault;
  el("vault-folder").value = settings.folder;
  el("include-images").checked = settings.includeImages;
  el("include-source").checked = settings.includeSource;
}

async function persistNote() {
  if (writing) return;
  writing = true;
  updateControls();
  try {
    const snapshot = currentNote();
    const saved = await saveNote(snapshot);
    draft = { id: saved.id, url: saved.url, author: saved.author, capturedAt: saved.capturedAt };
    dirty = titleField.value !== snapshot.title || bodyField.value !== snapshot.body;
    status("已存入摘录库");
  } catch {
    status("保存失败，请重试，或先下载 Markdown。", true);
  } finally {
    writing = false;
    updateControls();
  }
}

function exportMarkdown() {
  return toMarkdown(currentNote(), settings.includeSource);
}

function openLink(href, downloadName) {
  const link = document.createElement("a");
  link.href = href;
  if (downloadName) link.download = downloadName;
  document.body.append(link);
  link.click();
  link.remove();
}

function downloadNote() {
  const file = new Blob([exportMarkdown()], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(file);
  openLink(url, fileNameFor(titleField.value));
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
  status("已发起 Markdown 下载");
}

async function copyNote() {
  await navigator.clipboard.writeText(exportMarkdown());
  status("Markdown 已复制");
}

async function sendToObsidian() {
  const cleanFolder = settings.folder.split(/[\\/]+/u).map((part) => part.trim()).filter((part) => part && part !== "." && part !== "..");
  const filename = fileNameFor(titleField.value);
  const suffix = new Date().toISOString().replace(/[-:TZ.]/gu, "").slice(0, 17);
  const uniqueName = filename.replace(/\.md$/u, " " + suffix + ".md");
  const file = [...cleanFolder, uniqueName].join("/");
  await navigator.clipboard.writeText(exportMarkdown());
  const vault = settings.vault ? "vault=" + encodeURIComponent(settings.vault) + "&" : "";
  exportMenu.open = false;
  openLink("obsidian://new?" + vault + "file=" + encodeURIComponent(file) + "&clipboard");
  status("已请求打开 Obsidian");
}

function inlineMarkdown(node, text) {
  const tokens = /(!?)\[([^\]\n]*)\]\((?:<([^>\n]+)>|([^\s)]+))\)|`([^`]+)`|\*\*([^*]+)\*\*/gu;
  let offset = 0;
  for (const match of text.matchAll(tokens)) {
    const [whole, image, label, bracketUrl, rawUrl, code, bold] = match;
    node.append(text.slice(offset, match.index));
    const url = httpUrl(bracketUrl || rawUrl);
    if (code) node.append(element("code", code));
    else if (bold) node.append(element("strong", bold));
    else if (image) node.append(element("span", "‹ 图片：" + (label || "链接") + " ›", "preview-image"));
    else if (url) {
      const link = element("a", label || url.hostname);
      link.href = url.href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      node.append(link);
    } else node.append(whole);
    offset = match.index + whole.length;
  }
  node.append(text.slice(offset));
}

function renderPreview(markdown) {
  const fragment = document.createDocumentFragment();
  let fenced = null;
  let fence = "";
  let list = null;
  for (const sourceLine of markdown.split(/\r?\n/u)) {
    const line = sourceLine.trim();
    const marker = /^(?:`{3,}|~{3,})/u.exec(line)?.[0];
    if (fenced) {
      if (marker?.startsWith(fence)) {
        fragment.append(element("pre", fenced.join("\n")));
        fenced = null;
      } else fenced.push(sourceLine);
      continue;
    }
    if (marker) {
      fenced = [];
      fence = marker;
      list = null;
      continue;
    }
    const item = /^(?:(\d+)\.|[-+*])\s+(.+)$/u.exec(line);
    if (item) {
      const tag = item[1] ? "OL" : "UL";
      if (list?.tagName !== tag) {
        list = element(tag.toLowerCase());
        fragment.append(list);
      }
      const li = element("li");
      inlineMarkdown(li, item[2]);
      list.append(li);
      continue;
    }
    list = null;
    if (!line) continue;
    const section = /^(#{1,6})\s+(.+)$/u.exec(line);
    const quote = /^>\s?(.*)$/u.exec(line);
    const tag = section ? "h" + Math.min(4, section[1].length + 1) : quote ? "blockquote" : "p";
    const block = element(tag);
    inlineMarkdown(block, section?.[2] || quote?.[1] || line);
    fragment.append(block);
  }
  if (fenced) fragment.append(element("pre", fenced.join("\n")));
  if (!fragment.childNodes.length) fragment.append(element("p", "正文为空。"));
  preview.replaceChildren(fragment);
}

for (const button of document.querySelectorAll("[data-view]")) button.addEventListener("click", () => selectView(button.dataset.view));
for (const field of [titleField, bodyField]) {
  field.addEventListener("input", () => {
    dirty = true;
    status("");
    updateText();
  });
}
el("article-mode").addEventListener("click", () => selectMode("article"));
el("selection-mode").addEventListener("click", () => selectMode("selection"));
el("refresh-capture").addEventListener("click", () => void refreshCapture());
el("edit-mode").addEventListener("click", () => changePreview(false));
el("preview-mode").addEventListener("click", () => changePreview(true));
el("save-note").addEventListener("click", () => void persistNote());
el("download-note").addEventListener("click", downloadNote);
el("copy-note").addEventListener("click", () => copyNote().catch(() => status("无法写入剪贴板，请改用下载。", true)));
el("obsidian-note").addEventListener("click", () => sendToObsidian().catch(() => status("无法准备 Obsidian 笔记，请先复制或下载。", true)));
el("settings-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    settings = await saveSettings({
      vault: el("vault-name").value,
      folder: el("vault-folder").value,
      includeImages: el("include-images").checked,
      includeSource: el("include-source").checked,
    });
    showSettings();
    status("设置已保存");
  } catch {
    status("设置保存失败，请再试一次。", true);
  }
});
document.addEventListener("click", (event) => {
  if (exportMenu.open && !exportMenu.contains(event.target)) exportMenu.open = false;
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") exportMenu.open = false;
  if (activeView === "compose" && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
    event.preventDefault();
    if (!el("save-note").disabled) void persistNote();
  }
});

try {
  settings = await readSettings();
} catch {
  status("本地设置读取失败，已使用默认设置。", true);
}
showSettings();
await refreshCapture(false);
