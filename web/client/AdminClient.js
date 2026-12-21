/** Admin cookies are scoped to the dedicated administrator hostname. */
export class AdminClient {
  csrf = '';
  async request(path, body) {
    const response = await fetch('/api/' + path, { credentials: 'same-origin', cache: 'no-store', redirect: 'error', ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-AgentBot-CSRF': this.csrf }, body: JSON.stringify(body) }) });
    const value = await response.json();
    if (!response.ok) throw Object.assign(new Error(value.error || '请求未能完成。'), { status: response.status });
    return value;
  }
  async session() { const value = await this.request('session'); this.csrf = value.csrf || ''; return value; }
  login(data) { return this.request('login', data); }
  logout() { return this.request('logout', {}); }
  manage(target, data) { return this.request('manage/' + target, data); }
}
