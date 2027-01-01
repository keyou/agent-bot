import {workspaceClient} from './WorkspaceClient.js';
import {FileClient} from './FileClient.js';
export async function previewData(bootstrap) {
  if (!bootstrap.hasAttribute('data-native')) return JSON.parse(bootstrap.textContent);
  return new FileClient(workspaceClient).preview(location.href);
}
