export const MAX_SITES = 50;

const label = /^[a-z0-9]+(?:[a-z0-9-]*[a-z0-9])?$/;

export function normalizeSite(input) {
  const value = typeof input === 'string' ? input.trim() : '';
  if (!value) return { ok: false, error: 'Enter a website, for example example.com.' };
  if (/^file:\/\//i.test(value)) {
    return { ok: true, pattern: 'file:///*', display: 'Local files (file://)' };
  }

  const prefix = /^(https?|\*):\/\//i.exec(value);
  const scheme = prefix?.[1].toLowerCase() ?? '*';
  const authority = value.slice(prefix?.[0].length ?? 0).split(/[/?#]/, 1)[0];
  const host = authority.toLowerCase().replace(/:\d+$/, '');
  const wildcard = host.startsWith('*.');
  const labels = (wildcard ? host.slice(2) : host).split('.');
  const ipv4 = labels.length === 4 && labels.every(part => /^\d+$/.test(part));

  if (host !== 'localhost' && (labels.length < 2 || !labels.every(part => label.test(part))
    || (ipv4 && labels.some(part => Number(part) > 255)))) {
    return { ok: false, error: 'Enter a valid website hostname, for example example.com.' };
  }

  return {
    ok: true,
    pattern: `${scheme}://${host}/*`,
    display: scheme === '*' ? host : `${scheme}://${host}`,
  };
}

export function sanitizeSites(value) {
  const sites = new Set();
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (typeof entry === 'string' && normalizeSite(entry).pattern === entry) sites.add(entry);
      if (sites.size === MAX_SITES) break;
    }
  }
  return [...sites];
}
