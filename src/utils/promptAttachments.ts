import { appendPromptQuotes, type PromptQuote } from "./promptQuotes.js";

const downloadedFilesHeading = "\n\n参考文件（已下载到本地）：\n";

export function appendDownloadedFiles(
  prompt: string,
  files: ReadonlyArray<{ fileName: string; filePath: string }>,
): string {
  return `${prompt}${downloadedFilesHeading}${files.map((file, index) =>
    `[文件 ${index + 1}：${file.fileName}] ${file.filePath}`).join("\n")}`;
}

export function queuedPromptContent({ text, displayPrompt }: { text: string; displayPrompt?: string }, quotes?: readonly PromptQuote[]) {
  const heading = text.indexOf(downloadedFilesHeading);
  const fileCount = heading < 0 ? 0 : [...text.slice(heading + downloadedFilesHeading.length).matchAll(/^\[文件 \d+：[^\n]+\] .+/gmu)].length;
  const quoteOffset = quotes?.length ? text.lastIndexOf(appendPromptQuotes("", quotes)) : -1;
  // Display text can be followed by downloaded files or conversation context attached at submission.
  const end = displayPrompt !== undefined && text.startsWith(`${displayPrompt}\n\n`)
    ? displayPrompt.length : quoteOffset >= 0 ? quoteOffset : fileCount ? heading : text.length;
  return { text: text.slice(0, end), suffix: text.slice(end), fileCount };
}

export function defaultResourcePromptFromCounts(imageCount: number, fileCount: number): string {
  if (imageCount > 0 && fileCount > 0) return "请查看附带的图片和文件";
  if (fileCount > 0) return fileCount === 1 ? "请查看这个文件" : "请查看这些文件";
  return imageCount === 1 ? "请查看这张图片" : "请查看这些图片";
}
