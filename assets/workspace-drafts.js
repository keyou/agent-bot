import {platform} from '../web/platform/PlatformServices.js';
(() => {
  const databaseName = 'agentbot-workspace-drafts';
  const storeName = 'attachments';

  class WorkspaceDraftFiles {
    constructor(base,uuid) {
      this.clipboardKey = JSON.stringify([base,'clipboard']);
      try {
        const key = 'agentbot-workspace-tab';
        const storage = window.sessionStorage;
        const tab = storage.getItem(key) || uuid();
        storage.setItem(key,tab);
        this.prefix = JSON.stringify([base,tab]).slice(0,-1)+',';
      } catch { /* The browser may block session storage. */ }
      this.writes = new Map();
      this.desktopWrites = new Map();
      this.desktopRetry = new Map();
      this.failed = new Set();
      if (this.prefix && window.indexedDB) void this.open();
    }
    open() {
      if (!this.prefix || !window.indexedDB) return Promise.resolve();
      return this.opening ??= new Promise(resolve => {
        const request = window.indexedDB.open(databaseName,1);
        request.onupgradeneeded = () => request.result.createObjectStore(storeName);
        request.onerror = request.onblocked = () => resolve(undefined);
        request.onsuccess = () => {
          const database = request.result;
          database.onversionchange = () => { database.close(); this.database = this.opening = undefined; };
          this.database = database; resolve(database);
        };
      }).catch(() => undefined);
    }
    key(task) { return this.prefix+JSON.stringify(task)+']'; }
    read(task) {
      const cached = this.readKey(this.key(task));
      const api = platform.drafts;
      if (!api?.readDraftFiles || task.startsWith('sess_tmp_')) return cached;
      return cached.then(async record => {
        if (record) return record;
        await this.desktopWrites.get(task);
        const stored = await api.readDraftFiles(task);
        if (!stored?.length) return;
        const draft = stored.map(({blob,...item}) => blob
          ? {...item,file:new File([blob.bytes],blob.name,{type:blob.type,lastModified:blob.lastModified})} : item);
        return {draft};
      });
    }
    mirrorDrafts(records) {
      const api = platform.drafts;
      if (!api?.writeDraftFiles) return;
      const writes = [];
      for (const [task,record] of records) {
        if (task.startsWith('stash:') || task.startsWith('sess_tmp_')) continue;
        // A slow paste must never overwrite a subsequent removal, or block another task.
        const write = Promise.resolve(this.desktopWrites.get(task)).then(async () => {
          const items = record?.draft || [];
          const files = await Promise.all(items.map(async ({file,...item}) => file
            ? {...item,blob:{name:file.name,type:file.type,lastModified:file.lastModified,bytes:await file.arrayBuffer()}} : item));
          await api.writeDraftFiles(task,files.length ? files : null);
          this.desktopRetry.delete(task);
          return true;
        }).catch(() => {
          this.desktopRetry.set(task,record);
          return false;
        }).finally(() => {
          if (this.desktopWrites.get(task) === write) this.desktopWrites.delete(task);
        });
        this.desktopWrites.set(task,write);
        writes.push(write);
      }
      return Promise.all(writes).then(results => results.every(Boolean));
    }
    async flushDesktop() {
      while (this.desktopWrites.size) await Promise.all(this.desktopWrites.values());
      if (this.desktopRetry.size) await this.mirrorDrafts([...this.desktopRetry]);
      while (this.desktopWrites.size) await Promise.all(this.desktopWrites.values());
      return !this.desktopRetry.size;
    }
    stashKey(task) { return 'stash:'+task; }
    readStashes(task) { return this.readKey(this.key(this.stashKey(task))); }
    async readKey(key) {
      const database = this.database ?? await this.open();
      if (!database) return;
      return new Promise((resolve,reject) => {
        const request = database.transaction(storeName).objectStore(storeName).get(key);
        request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error);
      });
    }
    writeClipboard(id,items) {
      const record = this.clipboard = {id,items};
      void this.transaction(store => store.put(record,this.clipboardKey));
    }
    async readClipboard(id) {
      if (this.clipboard?.id === id) return this.clipboard.items;
      const record = await this.readKey(this.clipboardKey).catch(() => undefined);
      if (record?.id === id) return record.items;
    }
    write(records) {
      const token = {};
      for (const [task] of records) this.writes.set(task,token);
      this.protectPending();
      const mirror = this.mirrorDrafts(records);
      return this.transaction(store => {
        for (const [task,record] of records) {
          if (record) store.put(record,this.key(task));
          else store.delete(this.key(task));
        }
      }).then(async written => {
        if (mirror && !await mirror) written = false;
        for (const [task,record] of records) {
          if (this.writes.get(task) !== token) continue;
          this.writes.delete(task);
          if (!written && record) this.failed.add(task); else this.failed.delete(task);
        }
        this.protectPending();
        return written;
      });
    }
    async transaction(change) {
      const database = this.database ?? await this.open();
      if (!database) return false;
      return new Promise(resolve => {
        const transaction = database.transaction(storeName,'readwrite');
        transaction.oncomplete = () => resolve(true); transaction.onabort = transaction.onerror = () => resolve(false);
        try { change(transaction.objectStore(storeName)); } catch { transaction.abort(); }
      }).catch(() => false);
    }
    clear() {
      this.clipboard = undefined;
      if (!this.prefix) return;
      // All keys in this tab's range start with its prefix and a JSON string.
      const range = window.IDBKeyRange?.bound(this.prefix,this.prefix+'\uffff');
      if (!range) return;
      void this.transaction(store => { store.delete(range); store.delete(this.clipboardKey); });
      this.writes.clear(); this.failed.clear();
      this.protectPending();
    }
    hasUnstored() { return Boolean(this.writes.size || this.failed.size); }
    beforeUnload = event => { event.preventDefault(); event.returnValue = ''; };
    protectPending() {
      // A manual refresh can otherwise interrupt a write begun by a paste or drop.
      window.removeEventListener('beforeunload',this.beforeUnload);
      if (!this.disposed && this.hasUnstored()) window.addEventListener('beforeunload',this.beforeUnload);
    }
    dispose() { this.disposed = true; this.protectPending(); }
  }

  window.AgentBotWorkspaceDraftFiles = WorkspaceDraftFiles;
})();
