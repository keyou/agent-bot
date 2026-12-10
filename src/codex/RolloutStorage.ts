import { closeSync, openSync, readSync, statSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

const MAX_HEADER_BYTES = 256 * 1024;
const MAX_FORK_DEPTH = 64;

interface HistoryBase {
  threadId: string;
  endByteOffset: number;
}

function rolloutStorageBytes(filePath: string): number | undefined {
  try {
    const stats = statSync(filePath);
    return stats.isFile() ? stats.size : undefined;
  } catch {
    return undefined;
  }
}

export function indexedRolloutStorageBytes(codexHome: string, threadId: string): number | undefined {
  let database: Database.Database | undefined;
  try {
    database = new Database(path.join(codexHome, "state_5.sqlite"), {
      readonly: true, fileMustExist: true, timeout: 0,
    });
    return rolloutHistoryStorageBytes(indexedRolloutPath(database, threadId), threadId, database);
  } catch {
    return undefined;
  } finally {
    database?.close();
  }
}

export function rolloutHistoryStorageBytes(filePath: string | undefined, threadId: string, index?: Database.Database): number | undefined {
  if (!filePath) return undefined;
  const ownBytes = rolloutStorageBytes(filePath);
  if (ownBytes === undefined) return undefined;
  const firstBase = readHistoryBase(filePath, threadId, ownBytes);
  if (!firstBase) return ownBytes;

  // Paginated forks persist their exact source prefix in the header, not in the child rollout.
  // The prefix stays fixed even if the source advances or is archived.
  const seen = new Set([threadId]);
  const dbPath = index ? undefined : rolloutStateDbPath(filePath);
  let database = index;
  let total = ownBytes;
  let base: HistoryBase | undefined = firstBase;
  try {
    while (base && seen.size <= MAX_FORK_DEPTH && !seen.has(base.threadId)) {
      if (!Number.isSafeInteger(total + base.endByteOffset)) break;
      total += base.endByteOffset;
      seen.add(base.threadId);
      if (!database && dbPath) database = new Database(dbPath, { readonly: true, fileMustExist: true, timeout: 0 });
      if (!database) break;
      const sourcePath = indexedRolloutPath(database, base.threadId);
      base = sourcePath ? readHistoryBase(sourcePath, base.threadId, base.endByteOffset) : undefined;
    }
  } catch {
    // An unavailable index or ancestor must not block the compaction notification.
  } finally {
    if (database !== index) database?.close();
  }
  return total;
}

function indexedRolloutPath(database: Database.Database, threadId: string): string | undefined {
  const row = database.prepare("SELECT rollout_path FROM threads WHERE id = ?").get(threadId) as
    { rollout_path?: string } | undefined;
  return row?.rollout_path;
}

function rolloutStateDbPath(filePath: string): string | undefined {
  const directory = path.dirname(filePath);
  const sessions = path.basename(directory) === "archived_sessions"
    ? directory
    : path.resolve(directory, "..", "..", "..");
  if (!["sessions", "archived_sessions"].includes(path.basename(sessions))) return undefined;
  return path.join(path.dirname(sessions), "state_5.sqlite");
}

function readHistoryBase(filePath: string, threadId: string, maxBytes: number): HistoryBase | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(filePath, "r");
    const buffer = Buffer.allocUnsafe(Math.min(maxBytes, MAX_HEADER_BYTES));
    const read = readSync(fd, buffer, 0, buffer.length, 0);
    const header = buffer.subarray(0, read);
    const newline = header.indexOf(10);
    if (newline < 0) return undefined;
    const metadata = JSON.parse(header.toString("utf8", 0, newline)) as {
      type?: unknown;
      payload?: {
        id?: unknown;
        history_mode?: unknown;
        history_base?: { thread_id?: unknown; end_byte_offset?: unknown };
      };
    } | null;
    const meta = metadata?.payload;
    if (metadata?.type !== "session_meta" || meta?.id !== threadId || meta.history_mode !== "paginated") return undefined;
    const base = meta.history_base;
    const offset = base?.end_byte_offset;
    if (typeof base?.thread_id !== "string" || !base.thread_id
      || typeof offset !== "number" || !Number.isSafeInteger(offset) || offset <= 0) return undefined;
    return { threadId: base.thread_id, endByteOffset: offset };
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
