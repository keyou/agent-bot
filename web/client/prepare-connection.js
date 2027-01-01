import { workspaceClient } from './WorkspaceClient.js';
import { accountClient } from './AccountClient.js';
export async function prepareConnection(resourceUrls = []) {
  for (const value of resourceUrls) if (value) workspaceClient.trustResource(new URL(value, location.href).origin);
  const prefix = /^([/]api[/]devices[/][a-f0-9-]{36}[/]profiles[/][^/]+)(?:[/]|$)/u.exec(location.pathname)?.[1];
  if (!prefix) return;
  workspaceClient.configure({mode:'cloud',prefix});
  if(location.protocol === "agentbot-app:"){await workspaceClient.negotiate();return;}
  const session = await accountClient.session();
  if (!session.authenticated) throw new Error('登录已过期，请回到设备列表重新登录。');
  workspaceClient.authorize(session.csrf,session.workspaceCapabilities);
  await workspaceClient.negotiate();
}
