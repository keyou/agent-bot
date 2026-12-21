import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const runFile = promisify(execFile);
const MAX_DIFF_BYTES = 1024 * 1024;
const MAX_DIFF_LINES = 10_000;

export async function readGitFileDiff(filePath: string): Promise<string | undefined> {
  try {
    const stat = fs.statSync(filePath, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.size > 2 * 1024 * 1024)) return undefined;
    let cwd = path.dirname(filePath);
    while (!fs.existsSync(cwd)) {
      const parent = path.dirname(cwd);
      if (parent === cwd) return undefined;
      cwd = parent;
    }
    const signal = AbortSignal.timeout(4000);
    const env: NodeJS.ProcessEnv = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" };
    for (const name of Object.keys(env)) {
      if (/^GIT_(?:DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|CONFIG.*)$/u.test(name)) delete env[name];
    }
    const args = ["--no-pager", "--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", "core.quotepath=false"];
    const git = async (command: string[]): Promise<{ stdout: string; code: number }> => {
      try {
        const result = await runFile("git", [...args, ...command], { cwd, env, signal, windowsHide: true, maxBuffer: MAX_DIFF_BYTES, encoding: "buffer" });
        return { stdout: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(result.stdout), code: 0 };
      } catch (error) {
        const failure = error as { code?: unknown; stdout?: Buffer };
        if (typeof failure.code === "number") return { stdout: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(failure.stdout), code: failure.code };
        throw error;
      }
    };
    const head = await git(["rev-parse", "--verify", "--quiet", "HEAD"]);
    if (head.code !== 0) return undefined;
    // Diff must not execute repository clean/process filters or filesystem monitors.
    const filters = await git(["config", "--null", "--name-only", "--get-regexp", "^filter\\..*\\.(clean|process|required)$"]);
    if (filters.code !== 0 && filters.code !== 1) return undefined;
    const names = filters.stdout.split("\0").filter(Boolean);
    if (names.length > 128 || names.some((name) => !/^filter\.[^\r\n]+\.(?:clean|process|required)$/u.test(name))) return undefined;
    for (const name of names) args.push("-c", `${name}=${name.endsWith(".required") ? "false" : ""}`);
    const relative = path.relative(cwd, filePath).split(path.sep).join("/");
    const previous = await git(["ls-tree", "-z", "HEAD", "--", relative]);
    if (previous.code !== 0 || !previous.stdout) return undefined;
    const options = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--unified=3"];
    const result = await git([...options, "HEAD", "--", relative]);
    if (result.code > 1 || !result.stdout.startsWith("diff --git ")) return undefined;
    if (result.stdout.includes("\0") || /^Binary files /mu.test(result.stdout) || result.stdout.split("\n").length > MAX_DIFF_LINES) return undefined;
    return result.stdout;
  } catch {
    return undefined;
  }
}

export { renderGitFileDiff, renderRecordedDiff, renderDiffRows, highlightRecordedPatch, PATCH_HUNK_HEADER, type DiffLine } from "../rendering/Diff.js";

export const GIT_DIFF_PREVIEW_CSS = `
.git-diff, .workspace-comparison, .markdown-diff {
  --comparison-add:var(--diff-add, light-dark(#1d864e, #82d99f));
  --comparison-edit:var(--diff-edit, light-dark(#3174c5, #70aaf2));
  --comparison-remove:var(--diff-remove, light-dark(#b83f48, #f18484));
  --comparison-add-bg:var(--diff-add-bg, light-dark(#c7f2d6, #154535));
  --comparison-edit-bg:var(--diff-edit-bg, light-dark(#cfe4ff, #203c5c));
  --comparison-remove-bg:var(--diff-remove-bg, light-dark(#ffd6da, #552b31));
}
.code.git-diff {
  --diff-base:var(--surface-canvas, var(--bg, light-dark(#fff, #1a1b1d)));
  background-color:var(--diff-base);
  color:var(--diff-text, light-dark(#1f2328, #e0e3e8));
}
.git-diff .line { display:flex; width:max-content; min-width:100%; padding-right:0; }
.git-diff .diff-number { display:inline-block; flex:none; box-sizing:content-box; width:var(--new-line-number-width, 2ch); padding:0 6px; text-align:right; color:var(--change-stripe, var(--git-diff-gutter-text, light-dark(#6e7781, #9699a3))); border-right:1px solid var(--git-diff-gutter-border, light-dark(#d8dee4, #36373c)); text-decoration:none; user-select:none; }
.git-diff .diff-number:first-child { width:var(--old-line-number-width, 2ch); }
.git-diff .diff-marker { flex:0 0 1.4em; text-align:center; user-select:none; color:var(--change-stripe, inherit); }
.git-diff .diff-text { flex:1 0 auto; padding-inline-end:16px; white-space:pre; background-color:var(--diff-code-background, transparent); }
.git-diff .diff-hunk { padding-inline-start:6px; color:var(--git-diff-gutter-text, light-dark(#6e7781, #8b949e)); }
.git-diff .diff-addition { --change-stripe:var(--comparison-add); --diff-code-background:var(--comparison-add-bg); }
.git-diff .diff-replacement { --change-stripe:var(--comparison-edit); --diff-code-background:var(--comparison-edit-bg); }
.git-diff .diff-deletion { --change-stripe:var(--comparison-remove); --diff-code-background:var(--comparison-remove-bg); }
.git-diff .diff-inline-change, .session-code-line .diff-inline-change {
  padding-block:0.08em;
  background-color:color-mix(in srgb, var(--change-stripe) 36%, transparent);
  color:color-mix(in srgb, currentColor 74%, light-dark(black, white));
}
.session-code-deleted .diff-inline-change { --change-stripe:var(--diff-remove); }
.session-code-added .diff-inline-change { --change-stripe:var(--diff-add); }
.git-diff :is(.diff-addition, .diff-deletion) {
  --preview-line-overlay:var(--change-stripe);
}
.git-diff .line:is(.workspace-anchor, .is-target-line, :target) > .diff-text {
  background-color:color-mix(in srgb, var(--preview-line-overlay, light-dark(#4d8ada, #8eb0d6)) 22%, var(--diff-code-background, var(--diff-base)));
}
.git-diff .line:is(.is-target-line, :target) { background:transparent; box-shadow:none; }
.git-diff .diff-text :is(.hljs-keyword, .hljs-literal, .hljs-selector-tag, .hljs-section) { color:var(--diff-keyword, light-dark(#7040ad, #c6a6ff)); }
.git-diff .diff-text :is(.hljs-type, .hljs-title.class_) { color:var(--diff-type, light-dark(#066378, #87d9ea)); }
.git-diff .diff-text :is(.hljs-title:not(.class_), .hljs-built_in, .hljs-builtin-name) { color:var(--diff-title, light-dark(#963d19, #ffac8b)); }
.git-diff .diff-text :is(.hljs-string, .hljs-regexp) { color:var(--diff-string, light-dark(#176638, #8edfa4)); }
.git-diff .diff-text .hljs-number { color:var(--diff-number, light-dark(#8e2e5b, #ffa7ce)); }
.git-diff .diff-text :is(.hljs-attr, .hljs-attribute, .hljs-variable, .hljs-template-variable) { color:var(--diff-variable, light-dark(#775703, #ead484)); }
.git-diff .diff-text :is(.hljs-comment, .hljs-quote) { color:var(--syntax-comment, light-dark(#5c5c5c, #b8b8b8)); }
.git-diff .diff-text .hljs-meta { color:var(--diff-meta, light-dark(#586778, #acbec8)); }
.git-diff .diff-text .hljs-params { color:inherit; }
@media (max-width:640px) { .git-diff .diff-number { padding:0 4px; } }
`;
