import { execFile, type ExecFileOptionsWithStringEncoding } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { z } from "zod";
import { loadConfig } from "../config/loadConfig.js";
import { controlEndpoint } from "../cli/controlProtocol.js";
import { sanitizeUpdateDiagnostic } from "../cli/SelfUpdateRunner.js";
import { checkPublishedRequirements, finalizeSelfUpdatePlan, prepareSelfUpdate, recheckSelfUpdate, releaseSelfUpdatePlan, requireNpmSelfUpdateInstallation, SelfUpdatePreparationError } from "../cli/SelfUpdater.js";
import { publishedVersionSchema, stableVersionSchema } from "./PublishedRelease.js";

const resultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("current") }),
  z.object({ status: z.literal("prepared"), planPath: z.string().min(1), targetVersion: publishedVersionSchema }),
]);
type RunPreparation = (file: string, args: string[], options: ExecFileOptionsWithStringEncoding, onProgress?: (message: string) => void) => Promise<{ stdout: string }>;
const progressPrefix = "AGENT_BOT_UPDATE_PROGRESS ";
function progressMessage(line: string): string | undefined {
  if (!line.startsWith(progressPrefix)) return undefined;
  try {
    const message: unknown = JSON.parse(line.slice(progressPrefix.length));
    return typeof message === "string" ? message : undefined;
  } catch { return undefined; }
}
const runFile: RunPreparation = (file, args, options, onProgress) => new Promise((resolve, reject) => {
  const child = execFile(file, args, options, (error, stdout, stderr) => {
    if (error) {
      const diagnostic = stderr.split(/\r?\n/).filter((line) => progressMessage(line) === undefined).join("\n").trim();
      let preparationFailed = false;
      try { preparationFailed = z.object({ status: z.literal("preparation_failed") }).safeParse(JSON.parse(stdout)).success; } catch {}
      const Failure = preparationFailed ? SelfUpdatePreparationError : Error;
      reject(new Failure(sanitizeUpdateDiagnostic(diagnostic || error.message)));
    } else resolve({ stdout });
  });
  let pending = "";
  child.stderr?.on("data", (chunk: string) => {
    pending += chunk;
    const lines = pending.split(/\r?\n/);
    pending = lines.pop()!;
    for (const line of lines) {
      const message = progressMessage(line);
      if (message !== undefined) onProgress?.(message);
    }
  });
});
interface UpdateProfile { home: string; configPath: string; environment?: NodeJS.ProcessEnv }

export async function checkAutomaticUpdateSupport(profile: UpdateProfile, run: RunPreparation = runFile, version?: string): Promise<void> {
  z.object({ status: z.literal("supported") }).parse(await runPreparer("--check", profile, run, version));
}

export async function recheckPreparedUpdate(profile: UpdateProfile, planPath: string): Promise<void> {
  z.object({ status: z.literal("supported") }).parse(await runPreparer("--recheck", profile, runFile, planPath));
}

export async function prepareAutomaticUpdate(
  version: string,
  profile: UpdateProfile,
  run: RunPreparation = runFile,
  onProgress?: (message: string) => Promise<void>,
): Promise<z.infer<typeof resultSchema>> {
  stableVersionSchema.parse(version);
  const result = resultSchema.parse(await runPreparer(version, profile, run, undefined, onProgress));
  if (result.status === "prepared" && result.targetVersion !== version) {
    throw new Error("The prepared update does not match the announced version.");
  }
  return result;
}

export async function prepareSelectedUpdate(
  version: string,
  profile: UpdateProfile,
  run: RunPreparation = runFile,
  onProgress?: (message: string) => Promise<void>,
): Promise<z.infer<typeof resultSchema>> {
  publishedVersionSchema.parse(version);
  const result = resultSchema.parse(await runPreparer("--manual", profile, run, version, onProgress));
  if (result.status === "prepared" && result.targetVersion !== version) {
    throw new Error("The prepared update does not match the selected version.");
  }
  return result;
}

async function runPreparer(argument: string, profile: UpdateProfile, run: RunPreparation, version?: string, onProgress?: (message: string) => Promise<void>): Promise<unknown> {
  const environment: NodeJS.ProcessEnv = { ...(profile.environment ?? process.env), AGENT_BOT_HOME: profile.home, AGENT_BOT_CONFIG: profile.configPath };
  delete environment.AGENT_BOT;
  // npm preparation is synchronous and can take minutes; keep it off the live worker's event loop.
  let progress = Promise.resolve();
  const receive = (message: string): void => { progress = progress.then(() => onProgress?.(message)); };
  const options: ExecFileOptionsWithStringEncoding = {
    env: environment, windowsHide: true, encoding: "utf8", maxBuffer: 1_000_000,
  };
  try {
    const args = [fileURLToPath(import.meta.url), argument, ...(version ? [version] : [])];
    const { stdout } = onProgress ? await run(process.execPath, args, options, receive) : await run(process.execPath, args, options);
    return JSON.parse(String(stdout)) as unknown;
  } finally {
    await progress;
  }
}

async function main(): Promise<void> {
  if (process.argv[2] === "--check") {
    requireNpmSelfUpdateInstallation();
    if (process.argv[3]) await checkPublishedRequirements(publishedVersionSchema.parse(process.argv[3]));
    process.stdout.write(JSON.stringify({ status: "supported" }));
    return;
  }
  if (process.argv[2] === "--recheck") {
    await recheckSelfUpdate(z.string().min(1).parse(process.argv[3]));
    process.stdout.write(JSON.stringify({ status: "supported" }));
    return;
  }
  const manual = process.argv[2] === "--manual";
  const version = manual ? publishedVersionSchema.parse(process.argv[3]) : stableVersionSchema.parse(process.argv[2]);
  const config = loadConfig();
  const prepared = await prepareSelfUpdate({ version, onProgress: (message) => {
    process.stderr.write(progressPrefix + JSON.stringify(message) + "\n");
  } });
  if (prepared.status === "prepared") {
    try {
      finalizeSelfUpdatePlan(prepared.planPath, {
        controlEndpoint: controlEndpoint(config.storage.sqlitePath),
        databasePath: config.storage.sqlitePath,
        restartService: true,
        workingDirectory: process.cwd(),
        reason: `Agent Bot ${manual ? "更新" : "自动更新"}到 ${version}`,
      });
    } catch (error) {
      releaseSelfUpdatePlan(prepared.planPath);
      throw error;
    }
  }
  process.stdout.write(JSON.stringify(prepared));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  void main().catch((error: unknown) => {
    if (error instanceof SelfUpdatePreparationError) process.stdout.write(JSON.stringify({ status: "preparation_failed" }));
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
