import { desktopAuthorization } from '../src/protocol/DesktopContract.js';

const key = 'agentbot-desktop-login';
let finishing;
export function acceptDesktopRequest() {
  const pending = new URL(location.href).searchParams.get('desktop');
  if (!pending || window.top !== window) return;
  history.replaceState(null, '', '/');
  sessionStorage.removeItem(key);
  const input = desktopAuthorization.safeParse(parse(pending));
  if (input.success) sessionStorage.setItem(key, JSON.stringify({input:input.data, expires:Date.now()+600000}));
}

function parse(value) {
  try { return JSON.parse(value); } catch { return undefined; }
}

export function finishDesktopLogin(client, session) {
  if (finishing) return finishing;
  const raw = sessionStorage.getItem(key);
  if (!raw || window.top !== window) return false;
  sessionStorage.removeItem(key);
  const data = parse(raw);
  const request = desktopAuthorization.safeParse(data?.input);
  if (!request.success || !(Date.now() < data.expires)) return false;
  finishing = returnToDesktop(client, session.accountId, request.data).finally(() => { finishing = undefined; });
  return finishing;
}

async function returnToDesktop(client, accountId, input) {
  let review;
  if (input.device_request) {
    const device = await client.deviceLogin(input.device_request);
    if (device.requestId !== input.device_request) throw new Error('设备注册请求不匹配，请返回客户端重新登录。');
    review = {accountId, thumbprint:device.thumbprint};
  }
  const {redirectUri} = await client.request('/desktop/authorize', {...input, review});
  const target = new URL(redirectUri);
  if (target.origin+target.pathname !== input.redirect_uri || target.username || target.password ||
      target.hash || target.searchParams.size !== 2 || !target.searchParams.has('code') ||
      target.searchParams.get('state') !== input.state) throw new Error('登录返回地址无效。');
  location.replace(target.href);
  return true;
}
