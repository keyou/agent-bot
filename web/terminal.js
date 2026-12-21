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
const ready = prepareTerminal(config);
async function start() {
  if (config.prefix) {
    const session = await accountClient.session();
    if (!session.authenticated) throw new Error('登录已过期，请回到设备列表重新登录。');
    workspaceClient.configure({mode:'cloud',prefix:config.prefix,csrf:session.csrf});
    await workspaceClient.negotiate();
  }
  mountTerminal({ Terminal, FitAddon, workspaceClient, launchPath: config.launchPath });
  ready();
}
void start().catch(error => { ready(false); const notice = document.createElement('p'); notice.textContent = error.message; notice.setAttribute('role','alert'); document.body.replaceChildren(notice); });
