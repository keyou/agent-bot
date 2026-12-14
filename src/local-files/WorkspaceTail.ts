// A replacement is wrapped once, a text edit keeps the two unchanged ends.
// Nested keys are edits, null deletes a key. Only the wire JSON is compared.
type Edit = [unknown] | [number, string, number] | { [key: string]: Edit | null };

function edit(before: unknown, after: unknown): Edit | undefined {
  if (before === after) return;
  if (typeof before === "string" && typeof after === "string" && after.length > 32) {
    const limit = Math.min(before.length, after.length);
    let left = 0, right = 0;
    while (left < limit && before[left] === after[left]) left++;
    while (right < limit - left && before[before.length - right - 1] === after[after.length - right - 1]) right++;
    if (left + right > 16) return [left, after.slice(left, after.length - right), right];
  }
  if (!before || !after || typeof before !== "object" || typeof after !== "object"
    || Array.isArray(before) !== Array.isArray(after)) return [after];
  const changes: Record<string, Edit | null> = Object.create(null);
  const old = before as Record<string, unknown>, next = after as Record<string, unknown>;
  if (Array.isArray(before) && Array.isArray(after)) {
    if (before.length > after.length) changes.length = [after.length];
  } else {
    for (const key of Object.keys(old)) if (!Object.hasOwn(next, key)) changes[key] = null;
  }
  for (const key of Object.keys(next)) {
    const delta = edit(old[key], next[key]);
    if (delta !== undefined) changes[key] = delta;
  }
  return Object.keys(changes).length ? changes : undefined;
}

export function workspaceTailEdit(previous: string, current: string): Edit | undefined {
  if (current.length < 512) return;
  const delta = edit(JSON.parse(previous), JSON.parse(current));
  if (delta !== undefined && Buffer.byteLength(JSON.stringify(delta)) + 64 < Buffer.byteLength(current)) return delta;
}

// Embedded in the Workspace client. Keep the baseline independent of UI state.
export function applyWorkspaceTailEdit(before: unknown, delta: Edit): unknown {
  if (Array.isArray(delta)) {
    if (delta.length === 1) return delta[0];
    const [left, text, right] = delta;
    if (typeof before !== "string" || left < 0 || right < 0 || left + right > before.length) throw Error("Invalid text edit");
    return before.slice(0, left) + text + before.slice(before.length - right);
  }
  if (!before || typeof before !== "object") throw Error("Invalid tail baseline");
  const copy = (Array.isArray(before) ? before.slice() : { ...before }) as Record<string, unknown>;
  for (const [key, change] of Object.entries(delta)) {
    if (key === "__proto__") throw Error("Invalid tail key");
    if (change === null) delete copy[key];
    else copy[key] = applyWorkspaceTailEdit(copy[key], change);
  }
  return copy;
}
