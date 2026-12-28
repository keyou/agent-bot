// localStorage is already scoped to the service origin. Use the account and
// registration IDs, not the editable name or the short display numbers.
const cacheKey = (accountId, deviceId) => 'agentbot:device-name:' + accountId + ':' + deviceId;

export function rememberDeviceName(accountId, deviceId, name) {
  if (!accountId || !deviceId || !name) return;
  try {
    const key = cacheKey(accountId, deviceId);
    if (localStorage.getItem(key) !== name) localStorage.setItem(key, name);
  } catch { /* Storage is optional; the Profile owns the name. */ }
}

export function deviceDisplayName(accountId, device) {
  if (!accountId || !device.id) return device.name;
  if (device.nameSynced && !device.revokedAt) {
    rememberDeviceName(accountId, device.id, device.name);
    return device.name;
  }
  const key = cacheKey(accountId, device.id);
  try {
    if (device.revokedAt) localStorage.removeItem(key);
    else {
      const cached = localStorage.getItem(key);
      if (cached?.trim() && cached.length <= 100 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(cached)) return cached;
    }
  } catch { /* Fall back to the registration name. */ }
  return device.name;
}
