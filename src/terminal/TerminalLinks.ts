import { createHash, createHmac, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";

const record = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{8}$/u), jobId: z.string().regex(/^[a-f0-9-]{36}$/u) });
const workspaceRecord = z.object({ token: record.shape.token, cwd: z.string().min(1), ownerId: z.string().min(1), instance: z.string().regex(/^[a-f0-9]{16}$/u) });

export class TerminalLinks {
  constructor(private readonly directory: string, private readonly secret: Buffer) {
    fs.mkdirSync(directory, { recursive: true });
  }

  create(jobId: string): string {
    if (!/^[a-f0-9-]{36}$/u.test(jobId)) throw new Error("Invalid terminal job ID.");
    for (let attempt = 0; attempt < 16; attempt++) {
      const token = createHmac("sha256", this.secret).update(`terminal:open:${jobId}:${attempt}`).digest("base64url").slice(0, 8);
      if (this.resolve(token) === jobId) return token;
      try {
        fs.writeFileSync(this.filePath(token), JSON.stringify({ token, jobId }), { flag: "wx", mode: 0o600 });
        return token;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        if (this.resolve(token) === jobId) return token;
      }
    }
    throw new Error("Unable to allocate a terminal short link.");
  }

  createRecovery(): string {
    for (let attempt = 0; attempt < 16; attempt++) {
      const token = randomBytes(6).toString("base64url");
      try {
        // Reserve the shared namespace permanently: an expired recovery must never open a new Shell.
        fs.writeFileSync(this.filePath(token), JSON.stringify({ token, recovery: true }), { flag: "wx", mode: 0o600 });
        return token;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
    throw new Error("Unable to allocate a terminal recovery link.");
  }

  createWorkspace(cwd: string, ownerId: string, instance: string): string {
    workspaceRecord.omit({ token: true }).parse({ cwd, ownerId, instance });
    for (let attempt = 0; attempt < 16; attempt++) {
      const token = createHmac("sha256", this.secret).update(JSON.stringify(["terminal:workspace", cwd, ownerId, instance, attempt])).digest("base64url").slice(0, 8);
      const existing = this.resolveWorkspace(token);
      if (existing?.cwd === cwd && existing.ownerId === ownerId && existing.instance === instance) return token;
      try {
        fs.writeFileSync(this.filePath(token), JSON.stringify({ token, cwd, ownerId, instance }), { flag: "wx", mode: 0o600 });
        return token;
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    }
    throw new Error("Unable to allocate a workspace terminal link.");
  }

  resolveWorkspace(token: string): z.infer<typeof workspaceRecord> | undefined {
    if (!/^[A-Za-z0-9_-]{8}$/u.test(token)) return undefined;
    try {
      const parsed = workspaceRecord.safeParse(JSON.parse(fs.readFileSync(this.filePath(token), "utf8")) as unknown);
      return parsed.success && parsed.data.token === token ? parsed.data : undefined;
    } catch (error) {
      if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  resolve(token: string): string | undefined {
    if (!/^[A-Za-z0-9_-]{8}$/u.test(token)) return undefined;
    let content: string;
    try { content = fs.readFileSync(this.filePath(token), "utf8"); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    let value: unknown;
    try { value = JSON.parse(content) as unknown; } catch { return undefined; }
    const parsed = record.safeParse(value);
    return parsed.success && parsed.data.token === token ? parsed.data.jobId : undefined;
  }

  private filePath(token: string): string {
    // Hash filenames so case-sensitive URL tokens also work on Windows filesystems.
    return path.join(this.directory, `${createHash("sha256").update(token).digest("hex")}.json`);
  }
}
