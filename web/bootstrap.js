import { workspaceClient } from './client/WorkspaceClient.js';
import { accountClient } from './client/AccountClient.js';
import { retryWorkspaceConnection } from './client/WorkspaceRecovery.js';
import { connectionError } from './protocol/ProtocolError.js';
import { ConnectionNotice } from './ConnectionNotice.js';
const config = JSON.parse(document.getElementById('workspace-bootstrap')?.textContent || '{}');
const script = document.getElementById('workspace-script')?.getAttribute('src') || './assets/workspace.js';
Object.assign(document.body.dataset, {
  workspaceUrl: config.workspaceUrl || window.location.href,
  cloudServer: config.cloudServer || '',
  workspaceApp: config.root === undefined ? '/workspace' : config.appBase || '',
  workspaceRevision: config.revision || '',
  workspaceInstance: config.instance || '',
  root: config.root || '',
  project: config.project || 'Agent Bot',
  diagramScript: script.replace(/workspace\.js$/u, 'mermaid.js'),
  workspaceLogo: script.replace(/workspace\.js$/u, 'kaka.svg'),
});
if (config.project) document.title = config.project + ' · AgentBot Workspace';

const routePrefix = /^([/]api[/]devices[/][a-f0-9-]{36}[/]profiles[/][^/]+)(?:[/]|$)/u.exec(location.pathname)?.[1];
if (config.root === undefined || routePrefix) {
  // A relayed workspace installs the cloud app, independently of its device and profile.
  let manifest = document.querySelector('link[rel="manifest"]');
  if (!manifest) { manifest = document.createElement('link'); manifest.rel = 'manifest'; document.head.append(manifest); }
  manifest.href = '/manifest.webmanifest';
  document.querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"]').forEach(icon => {
    icon.href = '/assets/' + new URL(icon.href).pathname.split('/').pop();
  });
  const query = new URL(window.location.href).searchParams;
  const device = query.get('device'), profile = query.get('profile');
  const prefix = routePrefix || (device && profile ? '/api/devices/' + encodeURIComponent(device) + '/profiles/' + encodeURIComponent(profile) : '');
  workspaceClient.configure({mode:'cloud',prefix});
  if (routePrefix || device && profile) {
    document.body.dataset.workspaceApp = prefix + '/workspace';
    document.body.dataset.workspaceUrl = workspaceClient.url('/workspace').href;
  }
  const mount = document.querySelector('agentbot-workspace');
  mount?.remove();
  const container = document.createElement('div'); container.className = 'workspace-startup'; document.body.append(container);
  const status = document.createElement('p'); status.setAttribute('role', 'status');
  status.textContent = '正在连接设备…'; container.append(status);
  const retryControl = new EventTarget(), controller = new AbortController();
  let pending;
  const notice = new ConnectionNotice({cloud:true,retry:() => {
    if (pending) retryControl.dispatchEvent(new Event('retry'));
    else start();
  }});
  container.append(notice.element);
  const start = () => pending ??= (async () => {
    if (!prefix) { window.location.replace('/'); return; }
    await retryWorkspaceConnection(async () => {
      const session = await accountClient.session();
      if (!session.authenticated) throw connectionError(401);
      workspaceClient.account = session.account;
      workspaceClient.authorize(session.csrf,session.workspaceCapabilities);
      await workspaceClient.negotiate();
    },error => { status.hidden = true; notice.show({error,title:'暂时无法连接工作台'}); },controller.signal,retryControl);
    if (config.workspaceUrl) workspaceClient.trustResource(new URL(config.workspaceUrl).origin);
    document.body.dataset.workspaceApp = prefix + '/workspace';
    document.body.dataset.workspaceUrl = workspaceClient.url(config.workspaceUrl || '/workspace').href;
    notice.dispose(); container.remove(); window.removeEventListener('pagehide',stop);
    document.body.append(mount || document.createElement('agentbot-workspace'));
  })().catch(error => {
    if (!controller.signal.aborted) { status.hidden = true; notice.show({error}); }
  }).finally(() => { pending = undefined; });
  const stop = event => { if (!event.persisted) { controller.abort(); notice.dispose(); } };
  window.addEventListener('pagehide',stop);
  void start();
}
