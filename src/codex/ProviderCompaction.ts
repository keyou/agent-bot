import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { agentBotHome } from "../config/paths.js";

export const SUMMARY_PREFIX = "agentbot-summary-v1:";
const PROMPT = [
  "Create a concise handoff summary of this conversation for the assistant that will continue it.",
  "Preserve the user's requests, constraints, decisions, work completed, verification results, relevant file paths,",
  "and outstanding tasks with specific next steps. Distinguish confirmed facts from assumptions.",
  "Do not perform the tasks, call tools, or answer the user. Return only the summary in the user's language.",
].join(" ");

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export class CompactionError extends Error {}

// Codex persists the opaque checkpoint in its own rollout. Keep only the key
// locally, so a restarted route can read it without a second history store.
export class ProviderCompaction {
  constructor(readonly keyFile = path.join(agentBotHome(), "data", "codex-compaction.key")) {}

  private key(create: boolean): Buffer {
    if (create && !fs.existsSync(this.keyFile)) {
      fs.mkdirSync(path.dirname(this.keyFile), { recursive: true, mode: 0o700 });
      const temporary = this.keyFile + "." + randomUUID();
      fs.writeFileSync(temporary, randomBytes(32), { flag: "wx", mode: 0o600, flush: true });
      try { fs.linkSync(temporary, this.keyFile); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
      finally { fs.unlinkSync(temporary); }
    }
    if (!fs.lstatSync(this.keyFile).isFile()) throw new Error("Invalid compaction key file");
    const key = fs.readFileSync(this.keyFile);
    if (key.length !== 32) throw new Error("Invalid compaction key");
    return key;
  }

  restore(input: unknown[]): boolean {
    let restored = false;
    for (const [i, item] of input.entries()) {
      if (!record(item) || (item.type !== "compaction" && item.type !== "compaction_summary")
        || typeof item.encrypted_content !== "string" || !item.encrypted_content.startsWith(SUMMARY_PREFIX)) continue;
      try {
        const data = Buffer.from(item.encrypted_content.slice(SUMMARY_PREFIX.length), "base64url");
        const cipher = createDecipheriv("aes-256-gcm", this.key(false), data.subarray(0, 12), { authTagLength: 16 });
        cipher.setAuthTag(data.subarray(12, 28));
        const summary = Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString("utf8");
        input[i] = { type: "message", role: "assistant", content: [{ type: "output_text", text: "Conversation summary:\n" + summary }] };
        restored = true;
      } catch {
        throw new CompactionError("无法恢复本地上下文摘要，请检查 Agent Bot 数据目录中的 codex-compaction.key。");
      }
    }
    return restored;
  }

  prepare(body: Record<string, unknown>, input: unknown[]): boolean {
    const last = input.at(-1);
    if (!record(last) || last.type !== "compaction_trigger") return false;
    input[input.length - 1] = { type: "message", role: "user", content: [{ type: "input_text", text: PROMPT }] };
    delete body.tools;
    delete body.tool_choice;
    delete body.parallel_tool_calls;
    delete body.text;
    return true;
  }

  complete(response: Record<string, unknown>): Record<string, unknown> {
    const output = Array.isArray(response.output) ? response.output : [];
    const parts = output.flatMap(item => record(item) && item.type === "message" && item.role === "assistant"
      && item.phase !== "commentary" && Array.isArray(item.content) ? item.content : []);
    const summary = parts.flatMap(part => record(part) && part.type === "output_text" && typeof part.text === "string"
      ? [part.text] : []).join("\n").trim();
    if (!summary || (response.status && response.status !== "completed") || response.error) {
      throw new CompactionError("模型未返回完整的上下文摘要，已保留原上下文。");
    }
    try {
      const iv = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", this.key(true), iv);
      const bytes = Buffer.concat([cipher.update(summary, "utf8"), cipher.final()]);
      const encrypted = Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString("base64url");
      const checkpoint = { type: "compaction", encrypted_content: SUMMARY_PREFIX + encrypted };
      response.output = [checkpoint];
      return checkpoint;
    } catch {
      throw new CompactionError("无法保存本地上下文摘要，请检查 Agent Bot 数据目录的写入权限。");
    }
  }
}
