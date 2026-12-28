import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { deviceDisplayName, rememberDeviceName } from '../../web/client/DeviceNameCache.js';

const offline = { id: 'one', name: 'Registration', online: false };
const online = { ...offline, name: 'Study', online: true, nameSynced: true };

beforeEach(() => {
  const data = new Map();
  vi.stubGlobal('localStorage', {
    getItem: key => data.get(key) ?? null,
    setItem: vi.fn((key, value) => data.set(key, value)),
    removeItem: key => data.delete(key),
  });
});
afterEach(() => vi.unstubAllGlobals());

test('uses only the last reported name for this account and device, including during reconnect', () => {
  expect(deviceDisplayName('alice', offline)).toBe('Registration');
  expect(deviceDisplayName('alice', online)).toBe('Study');
  expect(deviceDisplayName('alice', online)).toBe('Study');
  expect(localStorage.setItem).toHaveBeenCalledTimes(1);
  expect(deviceDisplayName('bob', offline)).toBe('Registration');
  expect(deviceDisplayName('alice', { ...offline, id: 'two' })).toBe('Registration');
  expect(deviceDisplayName('alice', offline)).toBe('Study');
  expect(deviceDisplayName('alice', { ...offline, online: true })).toBe('Study');
  expect(deviceDisplayName('alice', { ...online, name: 'Work' })).toBe('Work');
  expect(deviceDisplayName('alice', offline)).toBe('Work');
  deviceDisplayName('alice', { ...online, name: offline.name });
  expect(deviceDisplayName('alice', offline)).toBe('Registration');
});

test('a confirmed rename is available immediately and revoking the device forgets it', () => {
  rememberDeviceName('alice', online.id, 'My laptop');
  expect(deviceDisplayName('alice', offline)).toBe('My laptop');
  deviceDisplayName('alice', { ...offline, revokedAt: 1 });
  expect(deviceDisplayName('alice', offline)).toBe('Registration');
});

test('a blocked, full or invalid cache cannot break the live list or replace the registration fallback', () => {
  localStorage.setItem.mockImplementation(() => { throw new Error('quota'); });
  expect(deviceDisplayName('alice', online)).toBe('Study');
  expect(deviceDisplayName('alice', offline)).toBe('Registration');
  localStorage.getItem = () => 'bad\nname';
  expect(deviceDisplayName('alice', offline)).toBe('Registration');
  vi.stubGlobal('localStorage', undefined);
  expect(deviceDisplayName('alice', online)).toBe('Study');
  expect(deviceDisplayName('alice', offline)).toBe('Registration');
});
