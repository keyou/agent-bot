export function turnAnswerFilename(turnId: string): string {
  return `turn-${turnId.replace(/[^A-Za-z0-9_-]/gu, "_").slice(0, 80) || "answer"}.md`;
}

export const MARKDOWN_EXPORT_CLIENT_SCRIPT = `(() => {
  async function copy(text) {
    const clipboard = window.navigator?.clipboard;
    if (typeof text !== "string" && clipboard?.write && window.ClipboardItem) {
      try {
        await clipboard.write([new window.ClipboardItem({ "text/plain": text.then(value => new Blob([value], { type: "text/plain" })) })]);
        return;
      } catch {}
    }
    if (typeof text !== "string") text = await text;
    if (clipboard?.writeText) {
      try { await clipboard.writeText(text); return; } catch {}
    }
    const active = document.activeElement, selection = window.getSelection?.();
    const ranges = selection ? Array.from({ length: selection.rangeCount }, (_, i) => selection.getRangeAt(i).cloneRange()) : [];
    const field = document.createElement("textarea");
    field.value = text;
    field.readOnly = true;
    field.style.cssText = "position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none";
    document.body.append(field);
    try {
      field.focus({ preventScroll: true });
      field.select();
      field.setSelectionRange(0, text.length);
      if (!document.execCommand?.("copy")) throw new Error("Clipboard unavailable");
    } finally {
      field.remove();
      active?.focus?.({ preventScroll: true });
      if (selection) {
        selection.removeAllRanges();
        for (const range of ranges) selection.addRange(range);
      }
    }
  }
  function download(markdown, filename) {
    const url = URL.createObjectURL(new Blob([markdown], { type: "text/markdown;charset=utf-8" }));
    const link = document.createElement("a");
    try {
      link.href = url;
      link.download = filename;
      link.hidden = true;
      document.body.append(link);
      link.click();
    } finally {
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }
  window.agentBotMarkdown = { copy, download };
})();\n`;
