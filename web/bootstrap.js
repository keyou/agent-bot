import {platform} from './platform/PlatformServices.js';
import { workspaceClient } from './client/WorkspaceClient.js';
import { acceptLocalHandoff } from './client/WorkspaceMode.js';
import { accountClient } from './client/AccountClient.js';
import { retryWorkspaceConnection } from './client/WorkspaceRecovery.js';
import { connectionError } from './protocol/ProtocolError.js';
import { ConnectionNotice } from './ConnectionNotice.js';
const config = platform.context || JSON.parse(document.getElementById('workspace-bootstrap')?.textContent || '{}');
if(platform.context?.pairedOrigin)workspaceClient.trustResource(platform.context.pairedOrigin);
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
  const device = config.device?.id ?? query.get('device'), profile = config.device?.profileId ?? query.get('profile');
  const prefix = routePrefix || (device && profile ? '/api/devices/' + encodeURIComponent(device) + '/profiles/' + encodeURIComponent(profile) : '');
  if (config.device) {
    const url = new URL(location.href);
    url.searchParams.set('device', config.device.deviceNumber);
    url.searchParams.set('profile', config.device.profileNumber);
    if (url.href !== location.href) history.replaceState(history.state, '', url);
  }
  workspaceClient.configure({mode:'cloud',prefix,device:config.device});
  if (platform.context) workspaceClient.trustResource(config.cloudServer);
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
      const session = await (platform.account || accountClient).session();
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
} else if (!acceptLocalHandoff(config.instance)) {
  // Remove the mount before the Workspace custom element can restore a local session.
  document.querySelector('agentbot-workspace')?.remove();
  const message = document.createElement('main');
  message.className = 'workspace-startup workspace-handoff-error';
  message.setAttribute('role', 'alert');
  const heading = document.createElement('h2'), detail = document.createElement('p');
  heading.textContent = '无法切换到本机';
  detail.textContent = '本机工作台与在线设备不一致，或 AgentBot 刚刚重启。请回到原标签页，确认设备后重试。';
  const back = document.createElement('button');
  back.type = 'button'; back.textContent = '返回在线工作台';
  back.onclick = () => window.close();
  message.append(heading, detail, back);
  document.body.append(message);
}
