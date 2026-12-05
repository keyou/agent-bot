export function toolTimestamp(value: unknown): number | undefined {
  // App Server uses zero when a tool timestamp is unavailable.
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value : undefined;
}
