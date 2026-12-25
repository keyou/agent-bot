import { createHash } from "node:crypto";
import { closeSync, openSync } from "node:fs";
import { setImmediate as yieldLoop } from "node:timers/promises";
import Database from "better-sqlite3";
import type { Logger } from "pino";
import { isTemporaryWorkspaceTask } from "../presentation/WorkspaceContext.js";
import { decodeMarkdownTextEntities } from "../presentation/MarkdownText.js";
import { matchWorkspaceMessage, type SessionRecord, type StateStore, type WorkspaceMessageMatch } from "../state/StateStore.js";
import type { WorkspaceAppServer } from "./WorkspaceAppServerSessions.js";
import { readSearchHistory, type Checkpoint, type SearchHistory } from "./WorkspaceHistorySource.js";

const lifetime = 30 * 24 * 60 * 60_000;
export function searchableConversation(task: SessionRecord, now = Date.now()) {
  return task.status !== "closed" && Date.parse(task.updatedAt) >= now - lifetime;
}

export type IndexTask = { task: SessionRecord; external: boolean; path?: string; runtime?: WorkspaceAppServer };
type Catalogue = { tasks: IndexTask[]; incomplete: boolean };
type Entry = { remote: string; revision: string; checkpoint: string | null; active: number };
type Hit = { task: string; turn: string; row: string; message: number };
function identity(task: SessionRecord) {
  const id = JSON.stringify([task.agentName, task.remoteSessionId]);
  // Refresh pre-decoding external indexes without invalidating local conversations.
  return task.localSessionId.startsWith("app_") ? id + ":entities" : id;
}
function revision(task: SessionRecord) { return JSON.stringify([task.updatedAt, task.lastTurnId, task.lastTurnStatus]); }

// Disposable, separate from the user's state database. The public text is
// stored once; trigram postings contain neither positions nor a copy of it.
function openIndex(path: string) {
  if (path !== ":memory:") closeSync(openSync(path, "a", 0o600));
  const db = new Database(path);
  try {
    db.exec(`PRAGMA auto_vacuum=FULL;
      PRAGMA journal_mode=WAL;
      PRAGMA synchronous=NORMAL;
      PRAGMA temp_store=MEMORY;
      CREATE TABLE IF NOT EXISTS tasks(task TEXT PRIMARY KEY, remote TEXT, revision TEXT, checkpoint TEXT, active INTEGER);
      CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY AUTOINCREMENT, fingerprint BLOB NOT NULL UNIQUE, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS placements(id INTEGER PRIMARY KEY, task TEXT NOT NULL, turn TEXT NOT NULL,
        row TEXT NOT NULL, message INTEGER NOT NULL, local INTEGER NOT NULL, position INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS by_task ON placements(task,local,turn);
      CREATE INDEX IF NOT EXISTS by_message ON placements(message);
      CREATE TRIGGER IF NOT EXISTS remove_placement AFTER DELETE ON placements BEGIN
        DELETE FROM messages WHERE id=old.message AND NOT EXISTS(SELECT 1 FROM placements WHERE message=old.message); END;
      CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(body, content='messages', content_rowid='id',
        tokenize='trigram', detail=none, columnsize=0);
      CREATE TRIGGER IF NOT EXISTS add_message AFTER INSERT ON messages BEGIN
        INSERT INTO search(rowid,body) VALUES(new.id,new.body); END;
      CREATE TRIGGER IF NOT EXISTS remove_message AFTER DELETE ON messages BEGIN
        INSERT INTO search(search,rowid,body) VALUES('delete',old.id,old.body); END;`);
    return db;
  } catch (error) { db.close(); throw error; }
}

export class WorkspaceConversationIndex {
  private db?: Database.Database;
  private timer?: NodeJS.Timeout;
  private stopped = false;
  private working = false;
  private pending = false;
  private nextScan = 0;
  private readonly dirty = new Set<string>();
  private readonly unavailable = new Set<string>();
  private readonly detach: () => void;
  private progress?: { done: number; total: number } = { done: 0, total: 0 };

  constructor(private readonly path: string, private readonly store: StateStore, private readonly catalogue: () => Promise<Catalogue>,
    private readonly logger: Pick<Logger, "warn">) {
    this.detach = store.onWorkspaceHistoryChanged(id => {
      this.dirty.add(id);
      this.schedule(500);
    });
    this.schedule(0);
  }

  close() {
    this.stopped = true;
    this.detach();
    clearTimeout(this.timer);
    this.db?.close();
  }

  get status() {
    return { indexing: this.progress, partial: this.unavailable.size > 0 || !this.db || undefined };
  }

  private schedule(delay: number) {
    if (this.stopped) return;
    if (this.working) { this.pending = true; return; }
    if (this.timer && this.pending) return;
    this.pending = delay < 15_000;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.refresh(false), delay).unref();
  }

  async refresh(full = true) {
    if (this.stopped || this.working) return;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.working = true;
    this.pending = false;
    try {
      const db = this.db ??= openIndex(this.path);
      const { tasks, incomplete } = await this.catalogue();
      if (this.stopped) return;
      const now = Date.now();
      const scan = full || now >= this.nextScan;
      if (scan) this.nextScan = now + 30_000;
      const active = tasks.filter(({ task }) => !isTemporaryWorkspaceTask(task.localSessionId) && searchableConversation(task, now))
        .sort((a, b) => Date.parse(b.task.updatedAt) - Date.parse(a.task.updatedAt));
      const ids = new Set(active.map(({ task }) => task.localSessionId));
      const records = db.prepare("SELECT task,active FROM tasks").all() as { task: string; active: number }[];
      const remove = db.transaction((id: string) => {
        db.prepare("DELETE FROM placements WHERE task=?").run(id);
        db.prepare("DELETE FROM tasks WHERE task=?").run(id);
      });
      for (const { task, active } of records) {
        if (ids.has(task)) continue;
        if (!incomplete || active < now - lifetime || this.store.getSession(task)?.status === "closed") {
          remove(task);
          this.store.clearWorkspaceSearchCache();
        }
      }
      for (const id of this.unavailable) if (!ids.has(id)) this.unavailable.delete(id);
      for (const id of this.dirty) if (!ids.has(id)) this.dirty.delete(id);
      let done = 0;
      for (const item of active) {
        if (this.stopped) return;
        const id = item.task.localSessionId;
        const entry = db.prepare("SELECT * FROM tasks WHERE task=?").get(id) as Entry | undefined;
        const same = entry?.remote === identity(item.task) ? entry : undefined;
        const dirty = this.dirty.delete(id);
        if (same && !dirty && !scan) { done++; continue; }
        if (!same || this.progress) this.progress = { done, total: active.length };
        try {
          await this.update(db, item, same, dirty, incomplete);
        } catch (error) {
          if (!this.stopped && !this.unavailable.has(id)) this.logger.warn({ error, task: id }, "Could not index Workspace conversation.");
          this.unavailable.add(id);
          if (dirty) this.dirty.add(id);
        }
        done++;
        await yieldLoop();
      }
      if (incomplete) { this.pending = true; this.nextScan = 0; }
    } catch (error) {
      if (!this.stopped) this.logger.warn({ error }, "Could not refresh Workspace conversation index.");
    } finally {
      this.progress = undefined;
      this.working = false;
      this.schedule(this.pending ? 1_500 : Math.min(30_000, Math.max(1_500, this.nextScan - Date.now())));
    }
  }

  private async update(db: Database.Database, { task, path, external, runtime }: IndexTask, old: Entry | undefined,
    dirty: boolean, incomplete: boolean) {
    const id = task.localSessionId, remote = task.remoteSessionId, remoteStamp = revision(task);
    const stamp = external ? remoteStamp : remoteStamp + ":" + this.store.workspaceSearchRevision(id);
    const checkpoint: Checkpoint | undefined = old?.checkpoint ? JSON.parse(old.checkpoint) : undefined;
    const cancelled = () => this.stopped;
    let failed = false;
    const source = remote && (path || !incomplete) ? await readSearchHistory(path, remote, runtime, remoteStamp, checkpoint, cancelled).catch(error => {
      if (!this.stopped && !this.unavailable.has(id)) this.logger.warn({ error, task: id }, "Could not read Workspace agent history.");
      failed = true;
      return undefined;
    }) : undefined;
    if (this.stopped) return;
    if (failed || external && !source && !checkpoint) this.unavailable.add(id);
    else this.unavailable.delete(id);
    if (!source && !dirty && old?.revision === stamp) return;
    const local: SearchHistory = new Map();
    if (!external && (dirty || old?.revision !== stamp)) {
      await this.store.visitWorkspaceMessages([task], (_, turn, messages) => {
        const imported = messages.some(m => m.row !== "answer" && m.text.includes("&")) && this.store.hasWorkspaceImportedTurn(id, turn);
        local.set(turn, imported ? messages.map(m => m.row === "answer" ? m : { ...m, text: decodeMarkdownTextEntities(m.text) }) : messages);
      }, cancelled);
      if (this.stopped) return;
      for (const group of this.store.workspaceRemovedTurns(id, this.store.workspaceTurnHead(task))) {
        for (const turn of group.ids) local.set(turn, []);
      }
    }
    // Forks and local snapshots often share long answers with their original rollout.
    const find = db.prepare("SELECT id FROM messages WHERE fingerprint=?").pluck();
    const add = db.prepare("INSERT INTO messages(fingerprint,body) VALUES (?,?)");
    const insert = db.prepare("INSERT INTO placements(task,turn,row,message,local,position) VALUES (?,?,?,?,?,?)");
    const messageId = (text: string) => {
      const fingerprint = createHash("sha256").update(text).digest();
      return find.get(fingerprint) ?? add.run(fingerprint, text).lastInsertRowid;
    };
    db.transaction(() => {
      if (!old) db.prepare("DELETE FROM placements WHERE task=?").run(id);
      if (source) {
        if (!source.append) db.prepare("DELETE FROM placements WHERE task=? AND local=0").run(id);
        let position = db.prepare("SELECT coalesce(max(position),0) FROM placements WHERE task=? AND local=0").pluck().get(id) as number;
        const exists = db.prepare("SELECT 1 FROM placements WHERE task=? AND local=0 AND turn=? AND row=? AND message=?");
        for (const [turn, messages] of source.turns) {
          position++;
          for (const { row, text } of messages) {
            const message = messageId((external || id.startsWith("app_")) && row !== "answer" ? decodeMarkdownTextEntities(text) : text);
            if (source.append && exists.get(id, turn, row, message)) continue;
            insert.run(id, turn, row, message, 0, position);
          }
        }
      }
      if (!external && (dirty || old?.revision !== stamp)) {
        // A local snapshot owns its turn, including hidden notification and reset turns.
        // Compare before writing so a single new prompt doesn't retokenize the branch.
        const existing = new Map<string, string[]>();
        for (const hit of db.prepare(`SELECT turn,row,body FROM placements p JOIN messages b ON b.id=p.message
          WHERE task=? AND local=1 ORDER BY p.id`).all(id) as { turn: string; row: string; body: string }[]) {
          if (!existing.has(hit.turn)) existing.set(hit.turn, []);
          existing.get(hit.turn)!.push(hit.row, hit.body);
        }
        const drop = db.prepare("DELETE FROM placements WHERE task=? AND local=1 AND turn=?");
        let position = local.size;
        for (const [turn, messages] of local) {
          const entries = messages.length ? messages : [{ row: "", text: "" }];
          const saved = existing.get(turn);
          existing.delete(turn);
          if (!saved || saved.length !== entries.length * 2 || entries.some((m, i) => m.row !== saved[2*i] || m.text !== saved[2*i+1])) {
            if (saved) drop.run(id, turn);
            for (const { row, text } of entries) insert.run(id, turn, row, messageId(text), 1, position);
          }
          position--;
        }
        for (const turn of existing.keys()) drop.run(id, turn);
      }
      db.prepare("INSERT OR REPLACE INTO tasks VALUES(?,?,?,?,?)")
        .run(id, identity(task), stamp, JSON.stringify(source?.checkpoint ?? checkpoint) ?? null, Date.parse(task.updatedAt));
    })();
  }

  async search(tasks: SessionRecord[], query: string, receive: (id: string, match: WorkspaceMessageMatch) => void,
    cancelled: () => boolean, include: (row: string) => boolean = () => true) {
    const db = this.db;
    if (!db || !query || cancelled()) return;
    const allowed = new Map(tasks.filter(task => searchableConversation(task)).map(task => [task.localSessionId, identity(task)]));
    if (!allowed.size) return;
    const projection = `SELECT m.task,m.turn,m.row,m.message,t.remote FROM placements m JOIN tasks t ON t.task=m.task`;
    const visible = `AND (m.local=1 OR NOT EXISTS(SELECT 1 FROM placements s WHERE s.task=m.task AND s.local=1 AND s.turn=m.turn))
      ORDER BY m.local DESC,m.position DESC,m.id`;
    const read = db.prepare("SELECT body FROM messages WHERE id=?").pluck();
    const excerpts = new Map<number, string | undefined>();
    const emit = (hit: Hit & { remote: string }) => {
      if (!include(hit.row) || allowed.get(hit.task) !== hit.remote) return;
      if (!excerpts.has(hit.message)) {
        const text = read.get(hit.message) as string;
        excerpts.set(hit.message, matchWorkspaceMessage(text, query, hit.row)?.excerpt);
      }
      const excerpt = excerpts.get(hit.message);
      if (excerpt) receive(hit.task, { turn: hit.turn, row: hit.row, excerpt });
    };
    if ([...query].length >= 3 && !/[%_]/.test(query)) {
      const hits = db.prepare(projection + " JOIN search ON search.rowid=m.message WHERE search.body LIKE ? " + visible)
        .all("%" + query + "%") as (Hit & { remote: string })[];
      for (const hit of hits) emit(hit);
      return;
    }
    // Short Chinese terms and literal wildcard characters cannot use a trigram.
    const scan = db.prepare(projection + " WHERE m.task=? " + visible);
    let deadline = performance.now() + 6;
    for (const id of allowed.keys()) {
      if (this.stopped || cancelled()) break;
      for (const hit of scan.iterate(id) as Iterable<Hit & { remote: string }>) emit(hit);
      if (performance.now() >= deadline) { await yieldLoop(); deadline = performance.now() + 6; }
    }
  }
}
