export const FREE_MAX_BYTES = 20 * 1024 * 1024;
export const RAW_PREVIEW_BYTES = 1024 * 1024;

export function maxTreeBytes(registry) {
  const maxBytes = registry?.get('hugeFile')?.maxBytes;
  return Number.isFinite(maxBytes) ? Math.max(FREE_MAX_BYTES, maxBytes) : FREE_MAX_BYTES;
}

export function chooseMode(byteLength, registry) {
  if (byteLength <= FREE_MAX_BYTES) return 'tree';
  if (typeof registry?.get('hugeFile') === 'function') return 'pro-huge';
  return byteLength <= maxTreeBytes(registry) ? 'tree' : 'raw-too-large';
}
