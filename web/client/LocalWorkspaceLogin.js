const messageType = 'agentbot-local-login';
const receipt = /^[A-Za-z0-9_-]{43}$/u;

// The local origin only holds a liveness receipt. All account operations stay on the cloud site.
export class LocalWorkspaceLogin {
  constructor(server, signal, render) {
    this.server = server;
    this.key = messageType + ':' + server;
    this.render = render;
    this.signal = signal;
    const load = () => {
      try { this.state = localStorage.getItem(this.key); } catch { /* In-memory only. */ }
      this.render(receipt.test(this.state));
      void this.refresh();
    };
    window.addEventListener('storage', event => { if (!event.key || event.key === this.key) load(); }, { signal });
    window.addEventListener('focus', () => void this.refresh(), { signal });
    window.addEventListener('message', event => {
      const data = event.data;
      if (!this.popup || event.source !== this.popup || event.origin !== server ||
          data?.type !== messageType || data.nonce !== this.nonce) return;
      if (data.state !== null && !receipt.test(data.state)) return;
      this.popup = null;
      this.save(data.state);
    }, { signal });
    load();
  }
  save(state) {
    this.state = state;
    try { if (state) localStorage.setItem(this.key, state); else localStorage.removeItem(this.key); } catch { /* In-memory only. */ }
    this.render(!!state);
  }
  open(action) {
    this.nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
    const url = new URL('/', this.server);
    url.hash = new URLSearchParams({ local: action, origin: location.origin, nonce: this.nonce });
    this.popup = window.open(url.href, '_blank');
    return !!this.popup;
  }
  async refresh() {
    const state = this.state;
    if (!receipt.test(state) || this.pending === state) return;
    this.pending = state;
    try {
      const response = await fetch(new URL('/auth/login-state', this.server), {
        method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ state }),
        signal: AbortSignal.any([this.signal, AbortSignal.timeout(5000)]),
      });
      if (response.ok && (await response.json()).active === false && this.state === state && !this.signal.aborted) this.save(null);
    } catch { /* Network failures are not evidence of logout. */ }
    finally { if (this.pending === state) this.pending = undefined; }
  }
}

// Keep the request across an external identity provider redirect, not across unrelated navigation.
export function localLoginReturn() {
  const params = new URLSearchParams(location.hash.slice(1));
  if (location.hash || location.search || !window.opener) sessionStorage.removeItem(messageType);
  if (window.opener && params.has('local') && !location.search) {
    const action = params.get('local'), origin = params.get('origin'), nonce = params.get('nonce');
    history.replaceState(null, '', '/');
    if (['login', 'logout'].includes(action) && /^[a-f0-9]{32}$/u.test(nonce) &&
        /^https?:\/\//u.test(origin) && URL.canParse(origin) && new URL(origin).origin === origin) {
      sessionStorage.setItem(messageType, JSON.stringify({ action, origin, nonce, expires: Date.now() + 15 * 60_000 }));
    }
  }
  return async (session, client) => {
    const request = JSON.parse(sessionStorage.getItem(messageType) || 'null');
    if (!request || (!session.authenticated && request.action === 'login')) return false;
    sessionStorage.removeItem(messageType);
    if (request.expires < Date.now() || !window.opener || window.opener.closed) return false;
    const { origin, action, nonce } = request;
    let state = null;
    if (session.authenticated) {
      const question = action === 'login' ? '将当前登录状态同步给 ' + origin + '？不会授权此电脑的远程访问。'
        : '来自 ' + origin + ' 的请求：退出当前账号「' + session.account.name + '」？';
      if (!window.confirm(question)) return false;
      if (action === 'login') ({ state } = await client.request('/api/account/login-state', { origin }));
      else await client.logout();
    }
    window.opener.postMessage({ type: messageType, nonce, state }, origin);
    window.close();
    return action === 'logout';
  };
}
