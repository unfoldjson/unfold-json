export const FREE_MAX_BYTES = 20 * 1024 * 1024;
export const RAW_PREVIEW_BYTES = 1024 * 1024;

export function chooseMode(byteLength, registry) {
  if (byteLength <= FREE_MAX_BYTES) return 'tree';
  return registry?.has('hugeFile') ? 'pro-huge' : 'raw-too-large';
}
