import { createHash } from "node:crypto";
import type { Logger } from "pino";
import type { AgentRuntime, RemoteSessionSummary } from "../runtime/types.js";
import { supportsWorkspaceChat } from "../runtime/types.js";
import type { SessionRecord, StateStore } from "../state/StateStore.js";
import { createTurnViewState, hydrateTurnViewState } from "../presentation/TurnStateReducer.js";
import { decodeMarkdownTextEntities } from "../presentation/MarkdownText.js";
import type { TurnViewState } from "../presentation/turnViewTypes.js";
import type { WorkspaceActivity } from "./WorkspaceTimeline.js";

export type WorkspaceAppServer = Pick<AgentRuntime, "listRemoteSessions" | "readRemoteHistoryPage" | "readRemoteTurn"
  | "readRemoteSession" | "readSubagentProgress" | "readRemoteLatestUserPrompt" | "getAgentFamily" | "ownsThreadWriter">;
export type ExternalSession = SessionRecord & { remoteSessionId: string; external: true; rolloutPath?: string; subagent?: RemoteSessionSummary["subagent"] };
type LatestPrompt = { value?: string; expires: number; pending?: Promise<void> };
type DraftPage = { turns: ReturnType<typeof draftTurn>[]; cursor?: string };

function draftTurn(turn: TurnViewState) {
  const messages: { row: string; text: string }[] = [];
  if (turn.prompt) messages.push({ row: "prompt", text: decodeMarkdownTextEntities(turn.prompt) });
  for (const item of turn.activities) {
    if (item.kind === "user" && item.text) messages.push({ row: "activity:" + item.id, text: decodeMarkdownTextEntities(item.text) });
  }
  const answer = turn.finalResponse || turn.assistantText;
  if (turn.status === "completed" && answer) messages.push({ row: "answer", text: answer });
  return { id: turn.turnId, status: turn.status, messages };
}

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

function externalSessionId(agentName: string, remoteSessionId: string): string {
  return "app_" + createHash("sha256").update(JSON.stringify([agentName, remoteSessionId])).digest("hex");
}

function externalSession(agentName: string, remote: RemoteSessionSummary, archived: boolean): ExternalSession {
  return {
    external: true, localSessionId: externalSessionId(agentName, remote.id), remoteSessionId: remote.id, contextKey: "", runtimeKind: "codex",
    agentName, cwd: remote.cwd, title: remote.title || remote.preview || remote.id, rolloutPath: remote.rolloutPath, subagent: remote.subagent,
    modelProvider: remote.modelProvider, model: remote.model, modelBackendVariant: remote.modelBackendVariant, reasoningEffort: remote.reasoningEffort, permissionMode: remote.permissionMode,
    createdAt: timestamp(remote.createdAt), updatedAt: timestamp(remote.recencyAt ?? remote.updatedAt ?? remote.createdAt),
    status: archived ? "closed" : remote.status === "active" ? "running" : remote.status === "error" ? "failed" : "ready",
  };
}

// The catalogue is scoped to an authenticated Workspace service. Browsing a thread
// never registers a local task, subscribes to a writer, or changes a chat binding.
export class WorkspaceAppServerSessions {
  private readonly catalogues = new Map<boolean, Catalogue[]>();
  private readonly children = new Map<string, Map<string, ExternalSession>>();
  private readonly discoveries = new Map<string, number>();
  private readonly cursors = new Map<string, { cursor: string; before?: string }>();
  private readonly repairing = new Map<string, Promise<boolean>>();
  private readonly details = new Map<string, TurnViewState>();
  private readonly draftPages = new Map<ExternalSession, DraftPage>();
  private readonly prompts = new WeakMap<ExternalSession, LatestPrompt>();
  private closed = false;

  constructor(private readonly servers: ReadonlyMap<string, WorkspaceAppServer>,
    private readonly logger: Pick<Logger, "warn">, private readonly changed: () => void) {}

  close() {
    this.closed = true;
    this.catalogues.clear();
    this.children.clear();
    this.discoveries.clear();
    this.cursors.clear();
    this.details.clear();
    this.draftPages.clear();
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
          const existing = list.rows.get(row.localSessionId);
          if (!rows.has(row.localSessionId)) {
            rows.set(row.localSessionId, existing && JSON.stringify(existing) === JSON.stringify(row) ? existing : row);
          }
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
    if (changed && !this.closed) {
      this.children.clear();
      for (const lists of this.catalogues.values()) for (const catalogue of lists) {
        for (const row of catalogue.rows.values()) this.indexChild(row);
      }
      for (const [id, expires] of this.discoveries) if (expires <= Date.now()) this.discoveries.delete(id);
      this.changed();
    }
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

  getByRemoteId(agentName: string, remoteSessionId: string) {
    return this.get(externalSessionId(agentName, remoteSessionId));
  }

  private indexChild(row: ExternalSession) {
    if (!row.subagent) return;
    const key = externalSessionId(row.agentName, row.subagent.parentThreadId);
    const children = this.children.get(key) ?? new Map<string, ExternalSession>();
    children.set(row.remoteSessionId, row);
    this.children.set(key, children);
  }

  private async discoverChild(list: Catalogue, parent: string, id: string) {
    const runtime = this.servers.get(list.agent);
    if (!runtime?.readRemoteSession) return;
    try {
      const summary = await runtime.readRemoteSession(id, "metadata");
      if (this.closed || summary.id !== id || summary.subagent?.parentThreadId !== parent) return;
      const row = externalSession(list.agent, summary, false);
      if (list.rows.has(row.localSessionId)) return;
      list.rows.set(row.localSessionId, row);
      this.indexChild(row);
    } catch (error) {
      this.logger.warn({ error, agentName: list.agent }, "Could not read newly dispatched Workspace subagent.");
    }
  }

  async childrenFor(task: SessionRecord, activities: WorkspaceActivity[], initial: boolean) {
    if (!task.remoteSessionId || !this.servers.has(task.agentName)) return [];
    const key = externalSessionId(task.agentName, task.remoteSessionId);
    const dispatches = activities.filter(item => item.id.startsWith("subagents:") || item.kind === "tool" && item.toolKind === "subagent");
    if (dispatches.length) {
      const list = this.refresh(false).find(list => list.agent === task.agentName);
      if (initial && list && !list.expires) await list.pending;
      // During a live turn only look up newly dispatched IDs. Never block the
      // shared tail event loop on a thread read or reload the entire catalogue.
      if (list && !list.pending) for (const item of dispatches) {
        if (item.kind !== "tool" || item.status !== "completed") continue;
        for (const id of item.spawnedThreads ?? []) {
          const child = externalSessionId(task.agentName, id);
          if (list.rows.has(child) || (this.discoveries.get(child) ?? 0) > Date.now()) continue;
          this.discoveries.set(child, Date.now() + 10_000);
          void this.discoverChild(list, task.remoteSessionId, id);
        }
      }
    }
    return Array.from(this.children.get(key)?.values() ?? []);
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
    return Boolean(task.remoteSessionId && task.status !== "closed" && !("subagent" in task && task.subagent)
      && supportsWorkspaceChat(this.servers.get(task.agentName)));
  }

  latestPrompt(task: ExternalSession) {
    return this.prompts.get(task)?.value;
  }

  async loadLatestPrompts(tasks: ExternalSession[]) {
    const pending = tasks.map(task => this.loadLatestPrompt(task)).filter(promise => promise !== undefined);
    if (!pending.length) return;
    let timeout: NodeJS.Timeout | undefined;
    // Keep project pages responsive while the visible rows receive their summaries.
    await Promise.race([Promise.all(pending), new Promise<void>(resolve => { timeout = setTimeout(resolve, 250); })]);
    clearTimeout(timeout);
  }

  private loadLatestPrompt(task: ExternalSession) {
    const runtime = this.servers.get(task.agentName);
    if (!runtime?.readRemoteLatestUserPrompt) return;
    const saved = this.prompts.get(task);
    if (saved?.pending || (saved && saved.expires > Date.now())) return saved.pending;
    const entry: LatestPrompt = { value: saved?.value, expires: 0 };
    this.prompts.set(task, entry);
    const read = runtime.readRemoteLatestUserPrompt.bind(runtime);
    return entry.pending = Promise.resolve().then(() => read(task.remoteSessionId)).then(value => {
      if (this.prompts.get(task) === entry) this.rememberLatestPrompt(task, value);
    }, () => {
      entry.expires = Date.now() + 15_000;
      entry.pending = undefined;
    });
  }

  private rememberLatestPrompt(task: ExternalSession, value?: string) {
    if (value) value = decodeMarkdownTextEntities(value);
    const previous = this.prompts.get(task)?.value;
    this.prompts.set(task, { value, expires: Date.now() + 60_000 });
    if (previous !== value && !this.closed) this.changed();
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

  // Share the visible history with both draft helpers without importing the thread.
  private rememberDraftPage(task: ExternalSession, turns: TurnViewState[], cursor?: string) {
    if (this.closed || !this.supportsChat(task)) return;
    this.draftPages.delete(task);
    this.draftPages.set(task, { turns: turns.map(draftTurn), cursor });
    while (this.draftPages.size > 8) this.draftPages.delete(this.draftPages.keys().next().value!);
  }

  completedHead(task: ExternalSession) {
    const head = this.draftPages.get(task)?.turns[0];
    return head?.status === "completed" ? head.id : undefined;
  }

  async prepareDraft(task: ExternalSession) {
    if (this.draftPages.has(task) || this.closed || !this.supportsChat(task)) return;
    const page = await this.readPage(task);
    if (!this.draftPages.has(task)) this.rememberDraftPage(task, page.turns, page.cursor);
  }

  async visitWorkspaceMessages(tasks: SessionRecord[], receive: Parameters<StateStore["visitWorkspaceMessages"]>[1],
    cancelled: () => boolean, maxTurnsPerTask = 20) {
    for (const task of tasks) {
      const remote = this.get(task.localSessionId);
      if (!remote || remote !== task || cancelled()) continue;
      await this.prepareDraft(remote);
      const page = this.draftPages.get(remote);
      if (!page) continue;
      for (let i = 0; i < maxTurnsPerTask && !cancelled(); i++) {
        if (i >= page.turns.length && page.cursor) {
          const cursor = page.cursor;
          const older = await this.readPage(remote, cursor);
          if (cancelled()) return;
          // A suggestion and an inline prediction may have requested the same cursor.
          if (page.cursor === cursor) {
            page.turns.push(...older.turns.map(draftTurn));
            page.cursor = older.cursor;
          }
        }
        const turn = page.turns[i];
        if (!turn || receive(task.localSessionId, turn.id, turn.messages) === false) break;
      }
    }
  }

  // Save only the first page on attachment. Older turns stay paged across restarts.
  async importPage(store: StateStore, task: SessionRecord, before?: string, register?: () => SessionRecord) {
    const key = task.localSessionId;
    const previous = before ? this.historyCursor(store, task, before) : undefined;
    if (before && !previous) return;
    const { turns, cursor } = await this.readPage(previous ? { ...task, remoteSessionId: previous.remoteSessionId } : task, previous?.cursor);
    if (before && store.getTaskMetadata(key, "codex-history", before) !== previous?.saved) return;
    const local = register ? register() : store.getSession(key);
    if (!local?.remoteSessionId || local.remoteSessionId !== task.remoteSessionId) return;
    if (before && store.workspaceTurnPage(key, store.workspaceTurnHead(local), before, 1).beforeMissing) return;
    const head = turns[0];
    this.persistPage(store, local, previous?.remoteSessionId ?? local.remoteSessionId, turns, before, cursor);
    if (!before) {
      if (head) store.updateRuntimeSession(key, { lastTurnId: head.turnId, lastTurnStatus: head.status });
      store.setTaskMetadata(key, "workspace-app-history", local.remoteSessionId, "1");
    }
  }

  private persistPage(store: StateStore, task: SessionRecord, remoteSessionId: string,
    turns: TurnViewState[], before?: string, nextCursor?: string) {
    store.importCompletedTurnHistory({ localSessionId: task.localSessionId, contextKey: task.contextKey, agentName: task.agentName,
      remoteSessionId, workspacePage: { before, nextCursor }, turns: turns.slice().reverse().map(snapshot => {
        // A remote in-progress event does not establish local ownership of a running turn.
        if (snapshot.status === "running") snapshot.status = "cancelled";
        return { turnId: snapshot.turnId, snapshot, updatedAt: new Date(snapshot.completedAt ?? snapshot.startedAt).toISOString() };
      }) });
  }

  private historyCursor(store: StateStore, task: SessionRecord, before: string) {
    const saved = store.getTaskMetadata(task.localSessionId, "codex-history", before);
    const remote = task.remoteSessionId;
    if (!saved || !remote) return;
    if (saved.startsWith("{")) {
      try {
        const value = JSON.parse(saved) as { cursor?: unknown; remoteSessionId?: unknown };
        if (typeof value.cursor === "string" && typeof value.remoteSessionId === "string") {
          return { cursor: value.cursor, remoteSessionId: value.remoteSessionId, saved };
        }
      } catch { /* Legacy cursors were stored verbatim. */ }
    }
    const origin = store.getTurnRuntimeOrigin(before);
    if (task.localSessionId === externalSessionId(task.agentName, remote)
      || (origin?.agentName === task.agentName && origin.remoteSessionId === remote)) {
      return { saved, cursor: saved, remoteSessionId: remote };
    }
  }

  hasMoreHistory(store: StateStore, task: SessionRecord, before: string) {
    return Boolean(this.historyCursor(store, task, before));
  }

  async repairHistory(store: StateStore, task: SessionRecord): Promise<boolean> {
    const key = task.localSessionId, remote = task.remoteSessionId;
    // A reset changes the remote ID. Only repair the original adopted thread.
    if (!key.startsWith("app_") || !remote || key !== externalSessionId(task.agentName, remote)
      || store.getTaskMetadata(key, "workspace-app-history", remote)) return false;
    const existing = this.repairing.get(key);
    if (existing) return existing;
    const pending = this.repairHistoryTail(store, task, remote).catch(error => {
      this.logger.warn({ error, task: key }, "Could not restore the adopted Workspace conversation history.");
      return false;
    });
    this.repairing.set(key, pending);
    try { return await pending; }
    finally { this.repairing.delete(key); }
  }

  private async repairHistoryTail(store: StateStore, task: SessionRecord, remote: string): Promise<boolean> {
    const key = task.localSessionId, head = store.workspaceTurnHead(task);
    if (!head) return false;
    const tail = store.workspaceTurnPage(key, head, undefined, 20_000).ids.at(-1);
    if (tail && this.hasMoreHistory(store, task, tail)) {
      store.setTaskMetadata(key, "workspace-app-history", remote, "1");
      return false;
    }
    const anchor = tail ?? head;
    const seen = new Set<string>();
    let cursor: string | undefined, found = false;
    do {
      const page = await this.readPage(task, cursor);
      cursor = page.cursor;
      if (cursor && seen.has(cursor)) throw new Error("App Server repeated a thread/turns/list cursor.");
      if (cursor) seen.add(cursor);
      const index: number = found ? -1 : page.turns.findIndex(turn => turn.turnId === anchor);
      if (index >= 0) found = true;
      if (!found) continue;
      const older = page.turns.slice(index + 1);
      if (!older.length && cursor) continue;
      const current = store.getSession(key);
      if (!current || current.remoteSessionId !== remote || store.workspaceTurnHead(current) !== head) return false;
      this.persistPage(store, current, remote, older, anchor, cursor);
      store.setTaskMetadata(key, "workspace-app-history", remote, "1");
      return true;
    } while (cursor);
    return false;
  }

  // A browser may have paged further back before the first message was sent.
  // Fill only the gap between that known cursor and the stored conversation.
  async bridgeHistory(store: StateStore, task: SessionRecord, before: string) {
    const missing = new Set<string>();
    let current = before;
    while (!this.hasMoreHistory(store, task, current)) {
      const prior = this.cursors.get(task.localSessionId + ":" + current)?.before;
      if (!prior || missing.has(prior) || current === prior) return;
      missing.add(prior);
      current = prior;
    }
    for (const turn of [...missing].reverse()) await this.importPage(store, task, turn);
  }

  async history(task: ExternalSession, before?: string, anchor?: string, abandoned?: () => boolean) {
    const key = (turn: string) => task.localSessionId + ":" + turn;
    const cursor = before && this.cursors.get(key(before))?.cursor;
    if (before && !cursor) return;
    let { turns, cursor: next } = await this.readPage(task, cursor);
    if (!before) {
      this.rememberDraftPage(task, turns, next);
      const prompt = turns.map(turn => turn.activities.filter(item => item.kind === "user")
        .reverse().find(item => item.text.trim())?.text ?? turn.prompt).find(value => value?.trim());
      this.rememberLatestPrompt(task, prompt);
      if (anchor && next && !turns.some(turn => turn.turnId === anchor)) {
        // Use the opaque cursor after the hit, never the cursor after the latest page.
        const target = await this.servers.get(task.agentName)?.readRemoteTurn?.(task.remoteSessionId, anchor);
        if (target?.turnId === anchor) {
          turns = [hydrateTurnViewState(createTurnViewState(task.localSessionId, anchor, target.startedAt ?? 0,
            task.title, undefined, task.cwd), target)];
          next = target.olderCursor;
        } else {
          const seen = new Set<string>();
          while (next && !turns.some(turn => turn.turnId === anchor)) {
            if (abandoned?.() || seen.has(next)) return;
            seen.add(next);
            ({ turns, cursor: next } = await this.readPage(task, next));
          }
          if (!turns.some(turn => turn.turnId === anchor)) return;
        }
      }
    }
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
