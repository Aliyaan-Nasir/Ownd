/**
 * True when continuous animation is best avoided: Data Saver is on, or the browser reports at most 4 GB of memory or
 * at most four CPU cores. Browsers that do not report memory are treated as fast.
 */
export function isSlowDevice(): boolean {
  if (typeof navigator === "undefined") return false;
  const n = navigator as Navigator & { deviceMemory?: number; connection?: { saveData?: boolean } };
  if (n.connection?.saveData) return true;
  if (typeof n.deviceMemory !== "number") return false;
  return n.deviceMemory <= 4 || (n.hardwareConcurrency || 8) <= 4;
}
