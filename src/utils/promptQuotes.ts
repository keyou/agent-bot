import { z } from "zod";

export const PROMPT_QUOTE_TEXT_LIMIT = 20_000;
export const PROMPT_ANNOTATION_INSTRUCTION = "请阅读所附批注，并处理其中提出的要求。";

const lineNumber = z.string().regex(/^\d{1,10}(?:–\d{1,10})?$/u);
const quoteSource = z.union([
  z.object({ path: z.string().min(1).max(4096), directory: z.literal(true).optional(), wholeLines: z.literal(true).optional(), line: lineNumber.optional(),
    originalLine: lineNumber.optional(), originalPath: z.string().min(1).max(4096).optional() }).strict(),
  z.object({ label: z.string().trim().min(1).max(160), turn: z.string().max(400).optional() }).strict(),
  z.object({ label: z.string().trim().min(1).max(160), url: z.url({ protocol: /^https?$/u }).max(4096) }).strict(),
]);
const excerpt = z.string().max(100_000).refine(text => Boolean(text.trim()));
const sessionSource = z.object({
  sessionId: z.string().min(1).max(200).regex(/^[^\x00-\x1f\x7f]+$/u),
  title: z.string().trim().min(1).max(200),
}).strict();
const commitSource = z.object({
  commitId: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u),
  repository: z.string().min(1).max(4096),
  title: z.string().trim().min(1).max(500),
  author: z.string().trim().min(1).max(200).optional(),
  committedAt: z.iso.datetime().optional(),
  refs: z.string().trim().min(1).max(500).optional(),
}).strict();
export const promptQuotesSchema = z.array(z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("reference"), source: z.union([quoteSource, sessionSource, commitSource]), quote: excerpt.optional() }).strict(),
  z.object({ kind: z.literal("annotation"), source: quoteSource, quote: z.string().max(100_000), note: z.string().trim().min(1).max(PROMPT_QUOTE_TEXT_LIMIT) }).strict()
    .refine(({ quote, source }) => Boolean(quote.trim()) || ("path" in source && source.wholeLines === true && Boolean(source.line || source.originalLine)), { path: ["quote"] }),
]));
export type PromptQuote = z.output<typeof promptQuotesSchema>[number];

export function promptQuoteTextLength(item: PromptQuote): number {
  let length = (item.quote?.length ?? 0) + (item.kind === "annotation" ? item.note.trim().length : 0);
  for (const value of Object.values(item.source)) {
    if (typeof value === "string") length += value.length;
  }
  return length;
}

function indented(text: string): string {
  return text.split(/\r?\n/u).map(line => `    ${line}`).join("\n");
}

function quoteSourceText(source: PromptQuote["source"]): string {
  if ("sessionId" in source) return `会话标题：${source.title}\n会话 ID：${source.sessionId}`;
  if ("commitId" in source) return [`Git 提交：${source.title}`, `提交 ID：${source.commitId}`, `仓库路径：${source.repository}`,
    source.author && `作者：${source.author}`, source.committedAt && `提交时间：${source.committedAt}`,
    source.refs && `分支或标签：${source.refs}`].filter(Boolean).join("\n");
  if ("path" in source) return [source.directory ? `目录路径：${source.path}` : source.path,
    source.line && `第 ${source.line} 行`, source.originalLine && `变更前第 ${source.originalLine} 行`,
    source.originalPath && `变更前的文件：${source.originalPath}`].filter(Boolean).join(" · ");
  if ("url" in source) return `${source.label}\n${source.url}`;
  return source.turn ? `${source.label}\n轮次：${source.turn}` : source.label;
}

export function promptQuoteInstruction(quotes: readonly PromptQuote[] = []): string {
  if (quotes.some(item => item.kind === "annotation")) return PROMPT_ANNOTATION_INSTRUCTION;
  return quotes.length ? "请查看所附引用。" : "";
}

export function appendPromptQuotes(prompt: string, quotes: readonly PromptQuote[] = []): string {
  return [prompt, ...quotes.map(item => {
    const { source } = item;
    const locationOnly = "path" in source && (source.directory || source.wholeLines && Boolean(source.line || source.originalLine));
    return [item.kind === "annotation" ? "批注来源：" : "引用来源：", indented(quoteSourceText(source)),
      ...(item.quote && !locationOnly ? ["原文：", indented(item.quote)] : []),
      ...(item.kind === "annotation" ? ["用户批注：", indented(item.note)] : []),
    ].join("\n");
  })].join("\n\n");
}
