import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { z } from "zod";
import { cliText } from "./i18n.js";
import type { SelfUpdateResult } from "./SelfUpdateRunner.js";

const scheduledSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("current"), currentVersion: z.string(), targetVersion: z.string(), channel: z.string() }),
  z.object({ status: z.enum(["scheduled", "started"]), logPath: z.string(), resultPath: z.string(), planPath: z.string() }),
]);
const resultSchema = z.object({
  status: z.enum(["updated", "rolled-back", "failed"]), fromVersion: z.string(), toVersion: z.string(),
  activeVersion: z.string().optional(), initialized: z.boolean().optional(), serviceReady: z.boolean().optional(),
  pendingConnections: z.array(z.string()).optional(),
  fallback: z.enum(["npm", "backup"]).optional(), error: z.string().optional(), rollbackError: z.string().optional(), completedAt: z.string(),
});

export async function observeSelfUpdateCommand(
  cliEntry: string,
  args: string[],
  writeProgress: (text: string) => void,
): Promise<z.infer<typeof scheduledSchema> | (SelfUpdateResult & { logPath: string; resultPath: string })> {
  // The observer must not open SQLite: loaded native modules remain locked on Windows even after close().
  const stdout = await new Promise<string>((resolve, reject) => {
    const child = execFile(process.execPath, [cliEntry, "update", ...args.filter((arg) => arg !== "--json"), "--background", "--json"], {
      windowsHide: true, encoding: "utf8", maxBuffer: 1_000_000,
    }, (error, output, stderr) => error ? reject(new Error(stderr.trim() || error.message)) : resolve(output));
    child.stderr?.on("data", (chunk: string) => writeProgress(chunk));
  });
  const scheduled = scheduledSchema.parse(JSON.parse(stdout));
  if (scheduled.status === "current") return scheduled;
  writeProgress(cliText("Waiting for safe installation and service readiness...\n", "正在等待安全安装与服务就绪……\n"));
  writeProgress(`${cliText("Update log: ", "更新日志：")}${scheduled.logPath}\n`);
  const result = await waitForSelfUpdateResult(scheduled, writeProgress);
  return { ...result, logPath: scheduled.logPath, resultPath: scheduled.resultPath };
}

export function waitForSelfUpdateResult(
  operation: { logPath: string; resultPath: string; planPath: string },
  writeProgress: (text: string) => void,
): Promise<SelfUpdateResult> {
  return new Promise((resolve, reject) => {
    let offset = 0;
    let pending = "";
    const decoder = new StringDecoder("utf8");
    let settled = false;
    let lastNotice = Date.now();
    const watcher = fs.watch(path.dirname(operation.resultPath), () => check());
    const timer = setInterval(() => check(), 1_000);
    const finish = (error?: Error, result?: SelfUpdateResult): void => {
      if (settled) return;
      settled = true;
      clearInterval(timer);
      watcher.close();
      if (error) reject(error); else resolve(result!);
    };
    const check = (): void => {
      if (settled) return;
      try {
        if (fs.existsSync(operation.logPath)) {
          const size = fs.statSync(operation.logPath).size;
          if (size > offset) {
            const handle = fs.openSync(operation.logPath, "r");
            const bytes = Buffer.alloc(size - offset);
            let count: number;
            try { count = fs.readSync(handle, bytes, 0, bytes.length, offset); } finally { fs.closeSync(handle); }
            offset += count;
            const lines = (pending + decoder.write(bytes.subarray(0, count))).split("\n");
            pending = lines.pop()!;
            for (const line of lines) {
              const event = JSON.parse(line) as { event?: string; message?: string };
              if (event.event === "update_progress" && event.message) {
                writeProgress(event.message + "\n");
                lastNotice = Date.now();
              }
            }
          }
        }
        if (fs.existsSync(operation.resultPath)) {
          finish(undefined, resultSchema.parse(JSON.parse(fs.readFileSync(operation.resultPath, "utf8"))));
          return;
        }
        const plan = JSON.parse(fs.readFileSync(operation.planPath, "utf8")) as { lockPath: string; lockToken: string; pendingMarkerPath: string };
        const lock = fs.existsSync(plan.lockPath) ? JSON.parse(fs.readFileSync(plan.lockPath, "utf8")) as { token?: string } : undefined;
        if (lock?.token !== plan.lockToken) {
          if (fs.existsSync(operation.resultPath)) { check(); return; }
          finish(new Error(cliText("The update was cancelled or its reservation was released without a result.", "更新已取消，或更新锁已释放但没有生成结果。")));
          return;
        }
        if (fs.existsSync(plan.pendingMarkerPath)) {
          const marker = JSON.parse(fs.readFileSync(plan.pendingMarkerPath, "utf8")) as { phase?: string; runnerPid?: number };
          if (marker.phase === "running" && marker.runnerPid) {
            try { process.kill(marker.runnerPid, 0); } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== "EPERM") {
                if (fs.existsSync(operation.resultPath)) { check(); return; }
                finish(new Error(cliText("The update runner exited without a result. See the update log.", "更新进程退出但未生成结果，请查看更新日志。")));
              }
            }
          }
        }
        if (Date.now() - lastNotice >= 15_000) {
          writeProgress(cliText("Update is still pending or running; waiting for completion...\n", "更新仍在等待或执行中，继续等待完成……\n"));
          lastNotice = Date.now();
        }
      } catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
    };
    watcher.once("error", finish);
    check();
  });
}
