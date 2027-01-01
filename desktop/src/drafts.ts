import fs from "node:fs";
import path from "node:path";
import { serialize, deserialize } from "node:v8";
import { z } from "zod";
import { digest } from "./ProfileCloud.js";
import { write } from "./storage.js";
import type { Target } from "./targets.js";

const task = z
  .string()
  .min(1)
  .max(512)
  .refine((id) => !id.startsWith("sess_tmp_"));
const index = z.object({
  fresh: z.string().optional(),
  tasks: z.array(z.tuple([task, z.string()])),
  selected: task.optional(),
});
export type DraftIndex = z.infer<typeof index>;

export function draftScope(target: Target) {
  return target.home ? digest(JSON.stringify(["local", target.home, target.localProfileId])) : target.key;
}

// Only unsent composer content belongs here. Browser sessions, authorizations and outboxes stay transient.
export class DesktopDrafts {
  readonly directory: string;
  private readonly file: string;
  constructor(
    folder: string,
    readonly scope: string,
    readonly slot: number,
  ) {
    this.directory = path.join(folder, "drafts", scope, String(slot));
    this.file = path.join(this.directory, "index.json");
  }
  load(): DraftIndex {
    if (fs.existsSync(this.file)) {
      try {
        return index.parse(JSON.parse(fs.readFileSync(this.file, "utf8")));
      } catch {
        process.emitWarning("无法读取桌面草稿");
      }
    }
    return { tasks: [] };
  }
  save(value: unknown) {
    const data = index.parse(value);
    if (!data.fresh && !data.tasks.length && !data.selected) {
      fs.rmSync(this.file, { force: true });
      return;
    }
    write(this.file, JSON.stringify(data));
  }
  private attachmentPath(id: unknown) {
    return path.join(this.directory, digest(task.parse(id)) + ".draft");
  }
  async readAttachments(id: unknown) {
    try {
      return deserialize(await fs.promises.readFile(this.attachmentPath(id)));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  async saveAttachments(id: unknown, value: unknown) {
    const file = this.attachmentPath(id);
    if (value === null) {
      await fs.promises.rm(file, { force: true });
      return;
    }
    if (!Array.isArray(value)) throw new Error("草稿附件格式错误");
    await fs.promises.mkdir(this.directory, { recursive: true, mode: 0o700 });
    await fs.promises.writeFile(file + ".tmp", serialize(value), { mode: 0o600 });
    await fs.promises.rename(file + ".tmp", file);
  }
}
