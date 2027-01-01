import './asset-path.js';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import './terminal.css';
import { workspaceClient } from './client/WorkspaceClient.js';
import { accountClient } from './client/AccountClient.js';
import { prepareTerminal } from './terminal-bootstrap.js';
import { mountTerminal } from './terminal-controller.js';
const config = JSON.parse(document.getElementById('terminal-bootstrap').textContent);
if (location.protocol === 'agentbot-app:') {
  const prefix = /^([/]api[/]devices[/][a-f0-9-]{36}[/]profiles[/][^/]+)[/]/u.exec(location.pathname)?.[1] || '';
  const launchPath=location.pathname.slice(prefix.length);
  Object.assign(config,{native:true,workspace:true,directAccess:true,base:launchPath.slice(0,-9),prefix,launchPath});
}
const ready = prepareTerminal(config);
async function start() {
  if (config.prefix) {
    const session = config.native ? { authenticated:true } : await accountClient.session();
    if (!session.authenticated) throw new Error('登录已过期，请回到设备列表重新登录。');
    workspaceClient.configure({mode:'cloud',prefix:config.prefix,csrf:session.csrf});
    const descriptor = await workspaceClient.negotiate();
    if (config.native) config.launchPath = descriptor.basePath + config.launchPath;
  }
  mountTerminal({ Terminal, FitAddon, workspaceClient, launchPath: config.launchPath });
  ready();
}
void start().catch(error => { ready(false); const notice = document.createElement('p'); notice.textContent = error.message; notice.setAttribute('role','alert'); document.body.replaceChildren(notice); });
