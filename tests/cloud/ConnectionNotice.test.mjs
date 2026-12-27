import { afterEach, expect, test, vi } from 'vitest';
import { parseHTML } from 'linkedom';
import { ConnectionNotice, disconnectReason } from '../../web/ConnectionNotice.js';
import { connectionError } from '../../web/protocol/ProtocolError.js';
import { TransportError } from '../../web/transport/TransportError.js';

function environment() {
  const {document} = parseHTML('<html><body></body></html>');
  vi.stubGlobal('document',document);
  vi.stubGlobal('window',{navigator:{onLine:true},location:new URL('https://cloud.test/workspace?device=device&profile=profile&task=task#workspace=layout')});
  return document;
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

test('disconnect notices show trusted reasons, keep actions available, and release cooldown timers', async () => {
  vi.useFakeTimers();
  const document = environment();
  let finish;
  const retry = vi.fn(() => new Promise(resolve => {finish=resolve;})), refresh = vi.fn();
  const notice = new ConnectionNotice({retry,refresh,cloud:true}); document.body.append(notice.element);
  try {
    notice.show({error:connectionError(503,new Headers({'retry-after':'5'}))});
    expect(notice.reason.textContent).toContain('HTTP 503'); expect(notice.retry.disabled).toBe(true);
    expect(notice.reason.textContent).not.toContain('正在重启');
    await notice.retry.onclick(); expect(retry).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5000); expect(notice.retry.disabled).toBe(false);
    const pending = notice.retry.onclick(); await notice.retry.onclick(); expect(retry).toHaveBeenCalledOnce();
    expect(notice.retry.textContent).toBe('正在重连…');
    notice.refresh.click(); expect(refresh).toHaveBeenCalledOnce();
    finish(); await pending; notice.show({error:connectionError(403)});
    expect(notice.back.hidden).toBe(false); expect(notice.detail.hidden).toBe(true);
    expect(notice.retry.hidden).toBe(true); expect(notice.refresh.hidden).toBe(true);
    notice.hide(); expect(vi.getTimerCount()).toBe(0);
    notice.show({error:new Error('<script>secret server diagnostic</script>')});
    expect(notice.reason.textContent).toContain('暂时无法确定具体原因');
    expect(document.querySelector('script')).toBeNull();
    window.navigator.onLine = false;
    expect(disconnectReason(connectionError(503))).toContain('浏览器已离线');
    notice.dispose(); expect(vi.getTimerCount()).toBe(0); expect(document.body.children).toHaveLength(0);
  } finally {notice.dispose();}
});

test.each([
  [401,true,['login'],'登录已过期'],
  [403,true,['back'],'无权访问工作台'],
  [404,true,['back'],'工作台不可用'],
  [426,true,['refresh'],'工作台版本不兼容'],
  [400,true,['refresh'],'无法连接工作台'],
  [401,false,['refresh'],'本机工作台会话已失效'],
  [403,false,['refresh'],'无权访问工作台'],
  [404,false,['refresh'],'工作台不可用'],
  [429,true,['retry','refresh'],'连接已断开'],
  [503,true,['retry','refresh'],'连接已断开'],
])('HTTP %s in cloud=%s provides only meaningful actions', (status,cloud,actions,title) => {
  environment();
  const notice = new ConnectionNotice({retry:vi.fn(),cloud});
  try {
    notice.show({error:{status},title:'通用错误标题'});
    expect(['retry','refresh','back','login'].filter(key => !notice[key].hidden)).toEqual(actions);
    expect(notice.title.textContent).toBe(status >= 429 ? '通用错误标题' : title);
    if (status === 401 && cloud) {
      const url = new URL(notice.login.getAttribute('href'),window.location.href);
      expect(url.pathname).toBe('/');
      expect(url.searchParams.get('returnTo')).toBe('/workspace?device=device&profile=profile&task=task#workspace=layout');
    }
    if (!cloud) expect(notice.reason.textContent).not.toMatch(/当前账号|登录已过期|切换设备/);
  } finally { notice.dispose(); }
});

test('local access denial offers the configured cloud without forwarding a private URL or confusing expiry', () => {
  const document = environment();
  document.body.dataset.cloudServer = 'https://private.example';
  const notice = new ConnectionNotice({retry:vi.fn()});
  try {
    notice.show({error:connectionError(403)});
    expect(notice.login.hidden).toBe(true);
    notice.show({error:connectionError(403,undefined,'direct_access_denied')});
    expect(notice.title.textContent).toContain('无法直连');
    expect(notice.login.getAttribute('href')).toBe('https://private.example/#workspace');
    expect(notice.login.hidden).toBe(false);
    expect(notice.refresh.hidden).toBe(true);
    expect(notice.retry.hidden).toBe(true);
    notice.show({error:connectionError(401)});
    expect(notice.title.textContent).toContain('会话已失效');
    expect(notice.login.hidden).toBe(true);
    expect(notice.refresh.hidden).toBe(false);
  } finally { notice.dispose(); }
});

test('confirmed auth failures take precedence over offline detection and clear retry timers', async () => {
  vi.useFakeTimers(); environment();
  const retry = vi.fn(), notice = new ConnectionNotice({retry,cloud:true});
  try {
    notice.show({error:connectionError(503,new Headers({'retry-after':'60'}))});
    window.navigator.onLine = false;
    notice.show({error:connectionError(401)});
    expect(notice.title.textContent).toBe('登录已过期');
    expect(disconnectReason(connectionError(401))).toContain('登录已过期');
    expect(vi.getTimerCount()).toBe(0);
    await notice.retry.onclick(); expect(retry).not.toHaveBeenCalled();
    notice.show({error:new TransportError('expired')});
    expect(notice.retry.hidden).toBe(false); expect(notice.login.hidden).toBe(true);
    expect(notice.reason.textContent).toContain('浏览器已离线');
    window.navigator.onLine = true;
    notice.show({error:new TransportError('expired')});
    expect(notice.reason.textContent).toContain('WebRTC 连接授权已到期');
    notice.show({error:{code:'incompatible',retryable:false}});
    expect(notice.refresh.hidden).toBe(false); expect(notice.retry.hidden).toBe(true);
    expect(notice.refresh.dataset.primary).toBe('true');
  } finally { notice.dispose(); }
});
