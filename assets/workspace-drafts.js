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
    read(task) { return this.readKey(this.key(task)); }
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
      return this.transaction(store => {
        for (const [task,record] of records) {
          if (record) store.put(record,this.key(task));
          else store.delete(this.key(task));
        }
      }).then(written => {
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
