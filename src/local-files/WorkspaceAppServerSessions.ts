import { createHash } from "node:crypto";
import type { Logger } from "pino";
import type { AgentRuntime, RemoteSessionSummary } from "../runtime/types.js";
import type { SessionRecord, StateStore } from "../state/StateStore.js";
import { createTurnViewState, hydrateTurnViewState } from "../presentation/TurnStateReducer.js";
import type { TurnViewState } from "../presentation/turnViewTypes.js";

export type WorkspaceAppServer = Pick<AgentRuntime, "listRemoteSessions" | "readRemoteHistoryPage" | "readRemoteTurn" | "readRemoteSession" | "getAgentFamily">;
export type ExternalSession = SessionRecord & { remoteSessionId: string; external: true; preview?: string };
type Catalogue = {
  agent: string;
  fetchPage: NonNullable<WorkspaceAppServer["listRemoteSessions"]>;
  archived: boolean;
  rows: Map<string, ExternalSession>;
  expires: number;
  pending?: Promise<void>;
  failed?: boolean;
};

function timestamp(seconds?: number) {
  const date = new Date((seconds ?? 0) * 1_000);
  return Number.isFinite(date.getTime()) ? date.toISOString() : new Date(0).toISOString();
}

function externalSession(agentName: string, remote: RemoteSessionSummary, archived: boolean): ExternalSession {
  const digest = createHash("sha256").update(JSON.stringify([agentName, remote.id])).digest("hex");
  return {
    external: true, localSessionId: "app_" + digest, remoteSessionId: remote.id, contextKey: "", runtimeKind: "codex",
    agentName, cwd: remote.cwd, title: remote.title || remote.preview || remote.id, preview: remote.preview,
    modelProvider: remote.modelProvider, model: remote.model, reasoningEffort: remote.reasoningEffort, permissionMode: remote.permissionMode,
    createdAt: timestamp(remote.createdAt), updatedAt: timestamp(remote.recencyAt ?? remote.updatedAt ?? remote.createdAt),
    status: archived ? "closed" : remote.status === "active" ? "running" : remote.status === "error" ? "failed" : "ready",
  };
}

// The catalogue is scoped to an authenticated Workspace service. Browsing a thread
// never registers a local task, subscribes to a writer, or changes a chat binding.
export class WorkspaceAppServerSessions {
  private readonly catalogues = new Map<boolean, Catalogue[]>();
  private readonly cursors = new Map<string, { cursor: string; before?: string }>();
  private readonly details = new Map<string, TurnViewState>();
  private closed = false;

  constructor(private readonly servers: ReadonlyMap<string, WorkspaceAppServer>,
    private readonly logger: Pick<Logger, "warn">, private readonly changed: () => void) {}

  close() {
    this.closed = true;
    this.catalogues.clear();
    this.cursors.clear();
    this.details.clear();
  }

  private async load(list: Catalogue) {
    const rows = new Map<string, ExternalSession>(), seen = new Set<string>();
    let cursor: string | undefined;
    const failed = list.failed;
    try {
      do {
        const page = await list.fetchPage({ catalogue: true, archived: list.archived, limit: 100, cursor });
        if (this.closed) return;
        for (const remote of page.sessions) {
          if (!remote.id) continue;
          const row = externalSession(list.agent, remote, list.archived);
          if (!rows.has(row.localSessionId)) rows.set(row.localSessionId, row);
        }
        cursor = page.nextCursor || undefined;
        if (cursor && seen.has(cursor)) throw new Error("App Server repeated a thread/list cursor.");
        if (cursor) seen.add(cursor);
      } while (cursor);
      list.failed = false;
    } catch (error) {
      // Retain the last good pages while an individual server is unavailable.
      for (const [id, row] of list.rows) if (!rows.has(id)) rows.set(id, row);
      list.failed = true;
      this.logger.warn({ error, agentName: list.agent, archived: list.archived }, "Could not refresh Workspace App Server sessions.");
    } finally {
      list.pending = undefined;
      list.expires = Date.now() + (list.failed ? 15_000 : 60_000);
    }
    const changed = failed !== list.failed || rows.size !== list.rows.size
      || [...rows].some(([id, row]) => JSON.stringify(row) !== JSON.stringify(list.rows.get(id)));
    list.rows = rows;
    if (changed && !this.closed) this.changed();
  }

  private refresh(archived: boolean) {
    let lists = this.catalogues.get(archived);
    if (!lists) {
      lists = [];
      for (const [agent, runtime] of this.servers) {
        if (runtime.listRemoteSessions) lists.push({
          agent, fetchPage: runtime.listRemoteSessions.bind(runtime), archived, rows: new Map(), expires: 0,
        });
      }
      this.catalogues.set(archived, lists);
    }
    for (const list of lists) {
      if (!this.closed && !list.pending && Date.now() >= list.expires) {
        list.pending = Promise.resolve().then(() => this.load(list));
      }
    }
    return lists;
  }

  refreshOpened() {
    for (const archived of this.catalogues.keys()) this.refresh(archived);
  }

  async list(archived: boolean) {
    const lists = this.refresh(archived);
    const cold = lists.filter(list => list.pending && !list.expires);
    if (cold.length) {
      // Bound first paint even if a process is still starting.
      let timeout: NodeJS.Timeout | undefined;
      await Promise.race([Promise.all(cold.map(list => list.pending)),
        new Promise<void>(resolve => { timeout = setTimeout(resolve, 250); })]);
      clearTimeout(timeout);
    }
    return {
      rows: lists.flatMap(list => [...list.rows.values()]),
      syncing: cold.some(list => list.pending),
      failed: lists.filter(list => list.failed).map(list => list.agent),
    };
  }

  get(id: string) {
    for (const lists of this.catalogues.values()) {
      for (const list of lists) {
        const row = list.rows.get(id);
        if (row) return row;
      }
    }
  }

  async resolve(id: string) {
    if (!id.startsWith("app_")) return;
    const cached = this.get(id);
    if (cached) return cached;
    for (const archived of [false, true]) {
      await Promise.all(this.refresh(archived).map(list => list.pending));
      const row = this.get(id);
      if (row) return row;
    }
  }

  supportsChat(task: SessionRecord) {
    return Boolean(task.remoteSessionId && task.status !== "closed"
      && this.servers.get(task.agentName)?.getAgentFamily?.() === "codex");
  }

  private async readPage(task: SessionRecord, cursor?: string) {
    const runtime = this.servers.get(task.agentName);
    if (!runtime?.readRemoteHistoryPage || !task.remoteSessionId) throw new Error("当前 Agent 不支持读取历史。");
    const seen = new Set<string>();
    for (;;) {
      if (cursor) seen.add(cursor);
      const page = await runtime.readRemoteHistoryPage(task.remoteSessionId, { cursor, limit: 4 });
      if (page.nextCursor && seen.has(page.nextCursor)) throw new Error("App Server 重复返回了同一页对话。");
      cursor = page.nextCursor || undefined;
      if (!page.turns.length && cursor) continue;
      const turns = page.turns.map(turn => {
        const state = hydrateTurnViewState(createTurnViewState(task.localSessionId, turn.turnId, turn.startedAt ?? 0, task.title,
          undefined, task.cwd), turn);
        if (turn.inProgress) state.status = "running";
        return state;
      });
      return { turns, cursor };
    }
  }

  // Save only the first page on attachment. Older turns stay paged across restarts.
  async importPage(store: StateStore, task: SessionRecord, before?: string, register?: () => SessionRecord) {
    const key = task.localSessionId;
    const previous = before ? store.getTaskMetadata(key, "codex-history", before) : undefined;
    if (before && !previous) return;
    const { turns, cursor } = await this.readPage(task, previous);
    if (before && store.getTaskMetadata(key, "codex-history", before) !== previous) return;
    const local = register ? register() : store.getSession(key);
    if (!local?.remoteSessionId || local.remoteSessionId !== task.remoteSessionId) return;
    const head = turns[0], tail = turns.at(-1);
    if (head && tail) {
      // An old inProgress event is never evidence of a locally owned running turn.
      for (const state of turns) if (state.status === "running") state.status = "cancelled";
      store.importCompletedTurnHistory({ localSessionId: key, contextKey: local.contextKey, agentName: task.agentName,
        remoteSessionId: local.remoteSessionId, turns: turns.reverse().map(snapshot => ({
          turnId: snapshot.turnId, snapshot, updatedAt: new Date(snapshot.completedAt ?? snapshot.startedAt).toISOString(),
        })) });
      if (before) store.saveTurnParent(before, key, head.turnId);
      else store.updateRuntimeSession(key, { lastTurnId: head.turnId, lastTurnStatus: head.status });
      if (cursor) store.setTaskMetadata(key, "codex-history", tail.turnId, cursor);
    }
    if (before) store.removeTaskMetadata(key, "codex-history", before);
  }

  // A browser may have paged further back before the first message was sent.
  // Fill only the gap between that known cursor and the stored conversation.
  async bridgeHistory(store: StateStore, task: SessionRecord, before: string) {
    const missing = new Set<string>();
    let current = before;
    while (!store.getTaskMetadata(task.localSessionId, "codex-history", current)) {
      const prior = this.cursors.get(task.localSessionId + ":" + current)?.before;
      if (!prior || missing.has(prior)) return;
      missing.add(prior);
      current = prior;
    }
    for (const turn of [...missing].reverse()) await this.importPage(store, task, turn);
  }

  async history(task: ExternalSession, before?: string) {
    const key = (turn: string) => task.localSessionId + ":" + turn;
    const cursor = before && this.cursors.get(key(before))?.cursor;
    if (before && !cursor) return;
    const { turns, cursor: next } = await this.readPage(task, cursor);
    for (const state of turns) this.details.set(key(state.turnId), state);
    while (this.details.size > 32) this.details.delete(this.details.keys().next().value!);
    if (turns.length && next) this.cursors.set(key(turns.at(-1)!.turnId), { cursor: next, before });
    return { turns, more: Boolean(next) };
  }

  async detail(task: ExternalSession, turnId: string) {
    const saved = this.details.get(task.localSessionId + ":" + turnId);
    if (saved) return saved;
    const turn = await this.servers.get(task.agentName)?.readRemoteTurn?.(task.remoteSessionId, turnId);
    if (!turn || turn.turnId !== turnId) return;
    return hydrateTurnViewState(createTurnViewState(task.localSessionId, turnId, turn.startedAt ?? 0,
      task.title, undefined, task.cwd), turn);
  }
}
