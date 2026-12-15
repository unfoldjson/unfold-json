export const THEMES = ['system', 'light', 'dark'];

export function normalizeTheme(theme) {
  return THEMES.includes(theme) ? theme : 'system';
}
