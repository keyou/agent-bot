import { afterEach, expect, test, vi } from 'vitest';
import { WorkspaceLoginReturn, workspaceLoginUrl, workspaceReturnPath } from '../../web/client/WorkspaceLogin.js';

afterEach(() => vi.useRealTimers());
const destination = '/workspace?device=one&profile=profile%3Aone&task=task&chat=%7B%22turn%22%3A%22turn%22%7D#workspace=%7B%22v%22%3A1%7D';
const storage = () => {
  const data = new Map();
  return {getItem:key => data.get(key) ?? null,setItem:(key,value) => data.set(key,value),removeItem:key => data.delete(key)};
};

test.each(['//evil.test/workspace?device=x&profile=y','https://evil.test/workspace?device=x&profile=y',
  '/\evil.test/workspace?device=x&profile=y','/workspace/../auth/logout','/workspace?api=delete&device=x&profile=y',
  '/workspace','/auth/login','/workspace'+String.fromCharCode(10)+'?device=x&profile=y','/%2f%2fevil.test/workspace?device=x&profile=y',
  'javascript:alert(1)','/workspace?device=x'])('rejects unsafe or non-workspace return destinations: %s', value => {
  expect(workspaceReturnPath(value)).toBeUndefined();
  const login = new WorkspaceLoginReturn('https://cloud.test/?returnTo='+encodeURIComponent(value),storage());
  expect(login.take()).toBeUndefined();
});

test('password and external login return once to the original task, chat anchor and layout', () => {
  expect(workspaceReturnPath(destination)).toBe(destination);
  const href = workspaceLoginUrl('https://cloud.test'+destination);
  const first = new WorkspaceLoginReturn('https://cloud.test'+href,storage());
  expect(first.take()).toBe(destination); expect(first.take()).toBeUndefined();
  const shared = storage();
  new WorkspaceLoginReturn('https://cloud.test'+href,shared);
  const callback = new WorkspaceLoginReturn('https://cloud.test/',shared);
  expect(callback.take()).toBe(destination); expect(callback.take()).toBeUndefined();
});

test.each(['/?login=device-approval','/?invite=invitation','/#workspace','/#account-tools','/?returnTo=//evil.test'])('explicit navigation discards abandoned return paths: %s', path => {
  const shared = storage();
  new WorkspaceLoginReturn('https://cloud.test/?returnTo='+encodeURIComponent(destination),shared);
  expect(new WorkspaceLoginReturn('https://cloud.test'+path,shared).take()).toBeUndefined();
});

test('abandoned login destinations expire and unavailable storage still allows same-page login', () => {
  vi.useFakeTimers(); const shared = storage();
  new WorkspaceLoginReturn('https://cloud.test/?returnTo='+encodeURIComponent(destination),shared);
  vi.advanceTimersByTime(30*60*1000+1);
  expect(new WorkspaceLoginReturn('https://cloud.test/',shared).take()).toBeUndefined();
  const denied = new Proxy({}, {get:() => () => { throw new Error('Storage denied'); }});
  const login = new WorkspaceLoginReturn('https://cloud.test/?returnTo='+encodeURIComponent(destination),denied);
  expect(login.take()).toBe(destination);
});
