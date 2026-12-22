export type Theme = 'classic' | 'liquid-glass' | 'material';

export const THEMES: { id: Theme; name: string; hint: string; accent: string }[] = [
  { id: 'classic', name: 'Classic', hint: 'Plain and dark on the PCs', accent: '#18181b' },
  { id: 'liquid-glass', name: 'Liquid glass', hint: 'Clear panels over soft color', accent: '#0a6cff' },
  { id: 'material', name: 'Material', hint: 'Flat, tinted, rounded', accent: '#00696d' },
];

/** Black or white, whichever reads better on the color. */
function textOn(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return 1.05 / (lum + 0.05) >= (lum + 0.05) / 0.05 ? '#ffffff' : '#000000';
}

export function applyTheme(theme: Theme, accent: string): void {
  const color = accent || THEMES.find((t) => t.id === theme)!.accent;
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.setProperty('--accent', color);
  root.style.setProperty('--on-accent', textOn(color));
}
