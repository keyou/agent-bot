const storageKey = 'agentbot-workspace-return';
const maxAge = 30 * 60 * 1000;

/** Only workspace pages on this origin can be a post-login destination. */
export function workspaceReturnPath(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || /[\\\u0000-\u0020]/u.test(value)) return undefined;
  try {
    const url = new URL(value, 'https://workspace.invalid');
    if (url.origin !== 'https://workspace.invalid' || url.pathname !== '/workspace') return undefined;
    if (!url.searchParams.get('device') || !url.searchParams.get('profile') || url.searchParams.has('api')) return undefined;
    return url.pathname + url.search + url.hash;
  } catch { return undefined; }
}

export function workspaceLoginUrl(href) {
  const url = new URL(href);
  const path = workspaceReturnPath(url.pathname + url.search + url.hash);
  return path ? '/?returnTo=' + encodeURIComponent(path) : '/';
}

export class WorkspaceLoginReturn {
  constructor(location, storage) {
    this.storage = storage;
    const url = new URL(location), params = url.searchParams;
    // Explicit account/device/invitation navigation supersedes any abandoned login.
    if (params.has('login') || params.has('invite') || url.hash) { this.clear(); return; }
    if (params.has('returnTo')) {
      const path = workspaceReturnPath(params.get('returnTo'));
      this.clear();
      if (path) this.write({path, createdAt:Date.now()});
    }
  }
  write(value) {
    this.pending = value;
    try { this.storage.setItem(storageKey, JSON.stringify(value)); } catch { /* Same-page password login still works without storage. */ }
  }
  clear() {
    this.pending = undefined;
    try { this.storage.removeItem(storageKey); } catch { /* Storage can be disabled by the browser. */ }
  }
  take() {
    let value = this.pending;
    try { value ??= JSON.parse(this.storage.getItem(storageKey) || 'null'); } catch { /* Ignore invalid or unavailable storage. */ }
    this.clear();
    if (!value || !Number.isFinite(value.createdAt) || value.createdAt > Date.now() || Date.now() - value.createdAt > maxAge) return undefined;
    return workspaceReturnPath(value.path);
  }
}
