// Team colours as three `Color`s, for the 3D view only. The 2D-safe string form is `teamAccentCss` in palette.ts.
import { Color } from 'three';
import { PALETTES, type ThemeName } from './palette';

export function teamColor(hue: number, theme: ThemeName) {
  const p = PALETTES[theme];
  return new Color().setHSL(hue / 360, p.carpetSaturation, p.carpetLightness);
}

export function teamAccent(hue: number) {
  return new Color().setHSL(hue / 360, 0.62, 0.55);
}
