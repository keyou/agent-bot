import { renderFileDocument } from '../../src/rendering/FileDocument.js';
import { workspaceClient } from '../client/WorkspaceClient.js';
const cache = new WeakMap();
export function richHtml(value) {
  if (!value) return '';
  if (cache.has(value)) return cache.get(value);
  const html = value.kind ? renderFileDocument(value, url => workspaceClient.resource(url)) : value.html || '';
  cache.set(value, html); return html;
}
