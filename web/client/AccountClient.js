import { retryAfterMs } from '../../src/protocol/RetryPolicy.js';
import { SessionActivity } from './SessionActivity.js';

/** Same-origin account API; session cookies stay HttpOnly. */
export class AccountClient {
  csrf = '';
  async request(path, body, signal, workspaceCsrf) {
    const timeout = AbortSignal.timeout(15_000);
    const response = await fetch(path, { credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-AgentBot-CSRF': this.csrf,
        ...(workspaceCsrf && { 'X-Workspace-CSRF': workspaceCsrf }) }, body: JSON.stringify(body) }) });
    const value = await response.json().catch(error => { if (response.ok) throw error; return {}; });
    if (!response.ok) throw Object.assign(new Error(value.error || '请求失败，请重试。'), { status: response.status, retryAfterMs:retryAfterMs(response.headers.get('retry-after')) });
    return value;
  }
  async session() {
    const value = await this.request('/auth/session'); this.csrf = value.csrf || '';
    if (value.authenticated) this.startActivity(); else this.stopActivity();
    return value;
  }
  startActivity() {
    if ((!this.activity || this.activity.stopped) && globalThis.document?.addEventListener && globalThis.window?.addEventListener)
      this.activity = new SessionActivity(signal => this.request('/auth/session/activity', {}, signal));
  }
  stopActivity() { this.activity?.dispose(); this.activity = undefined; }
  devices() { return this.request('/api/devices'); }
  async renameDevice(device, name) {
    const base = '/api/devices/' + encodeURIComponent(device.id) + '/profiles/' + encodeURIComponent(device.profileId) + '/workspace';
    const { csrf } = await this.request(base + '/session');
    if (!csrf) throw new Error('无法连接设备，请刷新后重试。');
    return this.request(base + '/device-name', { name, previous: device.name }, undefined, csrf);
  }
  browserLogins(view, offset, signal) {
    return this.request('/api/account/sessions?' + new URLSearchParams({ view, offset }), undefined, signal);
  }
  revokeLogin(id) { return this.request('/api/account/sessions/' + encodeURIComponent(id) + '/revoke', {}); }
  options() { return this.request('/auth/options'); }
  invite() { return this.request('/api/invitations', {}); }
  invitedUsers(offset = 0) { return this.request('/api/invitations/registrations?offset=' + offset); }
  profile(data) { return this.request('/api/profile', data); }
  primaryEmail(email) { return this.request('/api/account/primary-email', { email }); }
  linkIdentity() { return this.request('/api/account/link-oidc', {}); }
  password(operation, credentials) { return this.request('/auth/accounts/' + operation, credentials); }
  deviceLogin(requestId) { return this.request('/api/device-login?request=' + encodeURIComponent(requestId)); }
  authorize(login, accountId, allow, method = 'device') { return this.request('/api/device-login/authorize', { requestId: login.requestId, thumbprint: login.thumbprint, accountId, allow, method }); }
  revoke(id) { return this.request('/api/devices/' + encodeURIComponent(id) + '/revoke', {}); }
  async logout() {
    this.stopActivity();
    try { const result = await this.request('/auth/logout', {}); this.csrf = ''; return result; }
    catch (error) { if (error.status !== 401) this.startActivity(); throw error; }
  }
}
export const accountClient = new AccountClient();
