import { displayToolCommand, formatShellCommandForDisplay } from "../presentation/ToolCommand.js";
import type { ToolState } from "../runtime/types.js";

type PreviewTool = Pick<ToolState, "title" | "kind" | "command">;

export interface PreviewToolHeading {
  title: string;
  command?: true;
  repl?: true;
}

export function previewToolHeading(tool: PreviewTool, commandLabel: string): PreviewToolHeading {
  const repl = isReplTool(tool);
  const command = tool.command || (tool.kind === "command" && shellPayload(tool.title) ? tool.title : undefined);
  const display = renderableToolCommand(command, repl);
  const fallback = repl ? "REPL" : command?.trim() ? (tool.kind === "command" ? commandLabel : tool.kind) : tool.title.trim() || tool.kind;
  return { title: display ? summarizeToolCommand(display) : fallback, command: display ? true : undefined, repl: repl ? true : undefined };
}

export function summarizeToolCommand(command: string): string {
  const summary = command.replace(/[\\`^][ \t]*\r?\n/gu, " ").replace(/\s+/gu, " ").trim();
  if (summary.length <= 160) return summary;
  return `${summary.slice(0, 157).trimEnd()}…`;
}

export function normalizeToolOutput(value: string): string {
  return value.replace(/\r\n?/gu, "\n").trim();
}

export function formatPreviewToolCommand(command: string): string {
  const normalized = (shellPayload(command) || command).replace(/\r\n?/gu, "\n").trim();
  const newline = normalized.indexOf("\n");
  if (newline >= 0) {
    const name = normalized.slice(0, newline).trim();
    const payload = normalized.slice(newline + 1).trim();
    if (name) {
      try {
        const parsed: unknown = JSON.parse(payload);
        if (parsed && typeof parsed === "object") return `${name}\n${JSON.stringify(parsed, null, 2)}`;
      } catch {
        // A multiline shell command need not contain JSON arguments.
      }
    }
  }
  return formatShellCommandForDisplay(normalized);
}

function shellPayload(command: string): string | undefined {
  const value = command.trim();
  const unwrapped = displayToolCommand(value);
  if (unwrapped !== undefined || !value.endsWith("…")) return unwrapped;
  // Saved summaries can end before the shell wrapper's closing quote.
  return displayToolCommand(value + "'") ?? displayToolCommand(value + '"');
}

export function isReplTool(tool: PreviewTool): boolean {
  const title = tool.title.trim();
  const titleLooksLikeToolName = title.length <= 120 && !/[\s"'`]/u.test(title);
  return tool.kind.toLowerCase().includes("repl")
    || (titleLooksLikeToolName && /(?:^|[._-])repl(?:$|[._-])/iu.test(title));
}

export function renderableToolCommand(command: string | undefined, repl: boolean): string | undefined {
  if (!command) return undefined;
  if (!repl) return formatPreviewToolCommand(command);
  const normalized = (shellPayload(command) || command).trim();
  const newline = normalized.indexOf("\n");
  if (newline >= 0) {
    try {
      const parsed: unknown = JSON.parse(normalized.slice(newline + 1).trim());
      if (parsed && typeof parsed === "object") {
        for (const key of ["input", "code", "script", "javascript", "source"]) {
          const value = (parsed as Record<string, unknown>)[key];
          if (typeof value === "string" && value.trim()) return formatReplSource(value);
        }
      }
    } catch {
      // Keep the original payload when a provider uses a non-JSON argument format.
    }
  }
  return formatReplSource(newline >= 0 ? normalized.slice(0, newline) : normalized);
}

function formatReplSource(source: string): string {
  const normalized = source.replace(/\r\n?/gu, "\n").trim();
  if (normalized.includes("\n")) return normalized;
  const lines: string[] = [];
  let current = "";
  let quote: "'" | "\"" | "`" | undefined;
  let escaped = false;
  for (const character of normalized) {
    current += character;
    if (escaped) { escaped = false; continue; }
    if (character === "\\" && quote) { escaped = true; continue; }
    if (quote) { if (character === quote) quote = undefined; continue; }
    if (character === "'" || character === "\"" || character === "`") { quote = character; continue; }
    if (character === ";") {
      lines.push(current.trim());
      current = "";
    }
  }
  if (current.trim()) lines.push(current.trim());
  return lines.join("\n");
}
