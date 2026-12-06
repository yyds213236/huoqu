const settingsKey = "huoqu.settings";
const notePrefix = "huoqu.note.";
const untitled = "未命名摘录";
const defaults = {
  vault: "",
  folder: "摘录",
  includeImages: true,
  includeSource: true,
};

let pendingWrite = Promise.resolve();

function writeInOrder(operation) {
  const write = pendingWrite.then(operation);
  pendingWrite = write.catch(() => {});
  return write;
}

function singleLine(value) {
  return typeof value === "string" ? value.replace(/\s+/gu, " ").trim() : "";
}

function normalizedSettings(value = {}) {
  return {
    vault: typeof value.vault === "string" ? value.vault.trim() : defaults.vault,
    folder: typeof value.folder === "string" ? value.folder.trim() : defaults.folder,
    includeImages: typeof value.includeImages === "boolean" ? value.includeImages : defaults.includeImages,
    includeSource: typeof value.includeSource === "boolean" ? value.includeSource : defaults.includeSource,
  };
}

function sourceUrl(value) {
  if (typeof value !== "string") return "";
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return "";
    if (url.username || url.password) return "";
    return url.href;
  } catch {
    return "";
  }
}

function dateString(value) {
  if (value === undefined || value === null || value === "") return "";
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : "";
}

async function storedSettings() {
  const data = await chrome.storage.local.get(settingsKey);
  return normalizedSettings(data[settingsKey] || {});
}

export async function readSettings() {
  await pendingWrite;
  return storedSettings();
}

export function saveSettings(settings) {
  return writeInOrder(async () => {
    const previous = await storedSettings();
    const saved = normalizedSettings({ ...previous, ...settings });
    await chrome.storage.local.set({ [settingsKey]: saved });
    return saved;
  });
}

export async function listNotes() {
  await pendingWrite;
  const data = await chrome.storage.local.get(null);
  return Object.entries(data)
    .filter(([key, note]) => key.startsWith(notePrefix) && note && typeof note.updatedAt === "string")
    .map(([, note]) => note)
    .sort((first, second) => second.updatedAt.localeCompare(first.updatedAt));
}

export function saveNote(note) {
  const id = singleLine(note.id) || crypto.randomUUID();
  const key = notePrefix + id;
  return writeInOrder(async () => {
    const data = await chrome.storage.local.get(key);
    const previous = data[key] || {};
    const now = new Date().toISOString();
    const body = note.body ?? previous.body;
    const saved = {
      id,
      title: singleLine(note.title ?? previous.title) || untitled,
      body: typeof body === "string" ? body : "",
      url: sourceUrl(note.url ?? previous.url),
      author: singleLine(note.author ?? previous.author),
      capturedAt: dateString(previous.capturedAt) || dateString(note.capturedAt) || now,
      updatedAt: now,
    };
    await chrome.storage.local.set({ [key]: saved });
    return saved;
  });
}

export function deleteNote(id) {
  return writeInOrder(() => chrome.storage.local.remove(notePrefix + id));
}

function markdownText(value) {
  return singleLine(value).replace(/[\\`*_{}\[\]<>#~!|]/gu, "\\$&");
}

export function toMarkdown(note, includeSource = true) {
  const parts = [`# ${markdownText(note.title) || untitled}`];
  if (includeSource) {
    const metadata = [];
    const author = markdownText(note.author);
    const url = sourceUrl(note.url);
    const captured = dateString(note.capturedAt);
    if (author) metadata.push(`作者：${author}`);
    if (url) metadata.push(`原文：[打开链接](<${url}>)`);
    if (captured) {
      const localDate = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" });
      metadata.push(`摘录于：${localDate.format(new Date(captured))}`);
    }
    if (metadata.length) parts.push(metadata.join("\n"));
  }
  if (typeof note.body === "string" && note.body.length) parts.push(note.body);
  const markdown = parts.join("\n\n");
  return markdown.endsWith("\n") ? markdown : markdown + "\n";
}

export function fileNameFor(title) {
  let name = singleLine(title).normalize("NFC")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/gu, "-")
    .replace(/\.md$/iu, "")
    .replace(/^[.\s]+|[.\s]+$/gu, "");
  name = Array.from(name).slice(0, 60).join("").replace(/[.\s]+$/gu, "");
  if (/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(name)) name = "_" + name;
  return (name || untitled) + ".md";
}
