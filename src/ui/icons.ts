import type { EmblemIcon, EmblemShape, PartSlot, PickupKind } from '@shared/index';

export function svgIcon(path: string, size = 18, className = ''): string {
  const cls = className ? ` class="${className}"` : '';
  return `<svg${cls} viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
}

export const UI_ICONS = {
  swords: () =>
    svgIcon('<path d="M14.5 17.5 3 6V3h3l11.5 11.5"/><path d="M13 19l6-6"/><path d="M16 16l4 4"/><path d="M19 21l2-2"/>'),
  arena: () =>
    svgIcon('<polygon points="12 2 21 7 21 17 12 22 3 17 3 7"/><circle cx="12" cy="12" r="3.5"/>'),
  wrench: () =>
    svgIcon('<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L4 17l3 3 5.3-5.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.5-2.5 2-3.4z"/>'),
  emblem: () =>
    svgIcon('<path d="M12 2l8 4v6c0 5-3.4 9.2-8 10-4.6-.8-8-5-8-10V6l8-4z"/><path d="M12 7l1.6 3.2 3.5.5-2.5 2.5.6 3.5-3.2-1.7-3.2 1.7.6-3.5-2.5-2.5 3.5-.5L12 7z"/>'),
  volumeOn: () =>
    svgIcon('<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/>'),
  volumeOff: () =>
    svgIcon('<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/>'),
  scrap: () =>
    svgIcon('<circle cx="12" cy="12" r="3.5"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.2 2.2M16.9 16.9l2.2 2.2M19.1 4.9l-2.2 2.2M7.1 16.9l-2.2 2.2"/>'),
  unlock: () =>
    svgIcon('<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 7.8-1.2"/>'),
  lock: () =>
    svgIcon('<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>'),
  back: () =>
    svgIcon('<path d="M15 18l-6-6 6-6"/>'),
  pause: () =>
    svgIcon('<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>'),
  play: () =>
    svgIcon('<polygon points="6 4 20 12 6 20 6 4"/>'),
  restart: () =>
    svgIcon('<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>'),
  shield: () =>
    svgIcon('<path d="M12 2l8 4v6c0 5-3.4 9.2-8 10-4.6-.8-8-5-8-10V6l8-4z"/>'),
  clock: () =>
    svgIcon('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  bolt: () =>
    svgIcon('<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>'),
  star: () =>
    svgIcon('<polygon points="12 2 15 8.5 22 9.3 17 14 18.2 21 12 17.5 5.8 21 7 14 2 9.3 9 8.5 12 2"/>'),
  plus: () =>
    svgIcon('<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>'),
  copy: () =>
    svgIcon('<rect x="9" y="9" width="12" height="12" rx="1"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/>'),
  trash: () =>
    svgIcon('<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M6 6l1 14h10l1-14"/>'),
  save: () =>
    svgIcon('<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/>'),
  fire: () =>
    svgIcon('<path d="M12 2c1 4-1 6-1 6s4-1 5 4a6 6 0 1 1-10 4c0-3 2-5 3-7 0 0 1 2 2 2 1-3 0-6 1-9z"/>'),
  flip: () =>
    svgIcon('<path d="M17 2l4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>'),
  brush: () =>
    svgIcon('<path d="M18 3l3 3-9 9-4 1 1-4 9-9z"/><path d="M5 19c1-1 3-1 3 1s-2 2-4 2c1-1 1-2 1-3z"/>'),
  eraser: () =>
    svgIcon('<path d="M20 14l-7 7H7l-4-4 10-10 7 7z"/><line x1="7" y1="21" x2="21" y2="21"/>'),
  mirror: () =>
    svgIcon('<line x1="12" y1="3" x2="12" y2="21"/><polygon points="3 17 9 7 9 17"/><polygon points="21 17 15 7 15 17"/>'),
  undo: () =>
    svgIcon('<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>'),
  redo: () =>
    svgIcon('<path d="M15 14l5-5-5-5"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/>'),
  bucket: () =>
    svgIcon('<path d="M19 11l-8-8-8.6 8.6a2 2 0 0 0 0 2.8l5.2 5.2a2 2 0 0 0 2.8 0L19 11z"/><path d="M5 2l5 5"/><path d="M2 13h15"/><path d="M22 20a2 2 0 1 1-4 0c0-1.6 2-3.6 2-3.6s2 2 2 3.6z"/>'),
  settings: () =>
    svgIcon('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>'),
  check: () =>
    svgIcon('<polyline points="20 6 9 17 4 12"/>'),
  helmet: () =>
    svgIcon('<path d="M12 3a8 8 0 0 0-8 8v3a4 4 0 0 0 4 4h8a4 4 0 0 0 4-4v-3a8 8 0 0 0-8-8z"/><path d="M5 12h14"/><path d="M9 12v3a3 3 0 0 0 6 0v-3"/>'),
  gamepad: () =>
    svgIcon('<rect x="2" y="6" width="20" height="12" rx="4"/><path d="M6 12h4M8 10v4"/><circle cx="15.5" cy="11" r="1"/><circle cx="17.5" cy="13" r="1"/>'),
  trophy: () =>
    svgIcon('<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2z"/>'),
  door: () =>
    svgIcon('<rect x="5" y="3" width="14" height="18" rx="1"/><circle cx="15" cy="12" r="1.2"/>'),
  ban: () =>
    svgIcon('<circle cx="12" cy="12" r="9"/><line x1="5.7" y1="5.7" x2="18.3" y2="18.3"/>'),
  skull: () =>
    svgIcon('<path d="M12 3a7 7 0 0 0-7 7c0 2.8 1.5 5 3.5 6.2V20h7v-3.8C17.5 15 19 12.8 19 10a7 7 0 0 0-7-7z"/><circle cx="9.5" cy="10.5" r="1.2"/><circle cx="14.5" cy="10.5" r="1.2"/>'),
  home: () =>
    svgIcon('<path d="M3 10.5L12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1v-9.5z"/>'),
  target: () =>
    svgIcon('<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4"/><line x1="12" y1="2" x2="12" y2="5.5"/><line x1="12" y1="18.5" x2="12" y2="22"/><line x1="2" y1="12" x2="5.5" y2="12"/><line x1="18.5" y1="12" x2="22" y2="12"/>'),
  dice: () =>
    svgIcon('<rect x="4" y="4" width="16" height="16" rx="2.5"/><circle cx="8.5" cy="8.5" r="1.2" fill="currentColor"/><circle cx="15.5" cy="8.5" r="1.2" fill="currentColor"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/><circle cx="8.5" cy="15.5" r="1.2" fill="currentColor"/><circle cx="15.5" cy="15.5" r="1.2" fill="currentColor"/>'),
  crown: () =>
    svgIcon('<path d="M3 18L5 7l5 4 2-6 2 6 5-4 2 11H3z"/><line x1="3" y1="21" x2="21" y2="21"/>'),
  calendar: () =>
    svgIcon('<rect x="3" y="5" width="18" height="16" rx="2"/><line x1="3" y1="10" x2="21" y2="10"/><line x1="8" y1="3" x2="8" y2="7"/><line x1="16" y1="3" x2="16" y2="7"/>'),
  infinity: () =>
    svgIcon('<path d="M18.178 8c5.096 0 5.096 8 0 8-5.095 0-7.133-8-12.739-8-4.585 0-4.585 8 0 8 5.606 0 7.644-8 12.74-8z"/>'),
  wings: () =>
    svgIcon('<path d="M12 18L3 9l4-1 5 4 5-4 4 1-9 9z"/><path d="M12 12V4"/>'),
  saw: () =>
    svgIcon('<circle cx="12" cy="12" r="4"/><path d="M12 2l2 3 3-1-1 3 3 2-3 2 1 3-3-1-2 3-2-3-3 1 1-3-3-2 3-2-1-3 3 1z"/>'),
  anvil: () =>
    svgIcon('<path d="M4 9h16l-2 4h-4v4l3 2H7l3-2v-4H6L4 9z"/><path d="M3 7h4v2H3z"/>'),
  fist: () =>
    svgIcon('<path d="M6 12V7a2 2 0 0 1 4 0v2h1V6a2 2 0 0 1 4 0v3h1V8a2 2 0 0 1 4 0v6a5 5 0 0 1-5 5H9a4 4 0 0 1-3-7z"/>'),
  close: () =>
    svgIcon('<line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/>'),
  medal: () =>
    svgIcon('<circle cx="12" cy="14" r="6"/><path d="M8.5 9L6 3h4l2 5 2-5h4l-2.5 6"/><circle cx="12" cy="14" r="2.2"/>'),
  snowflake: () =>
    svgIcon('<line x1="12" y1="2" x2="12" y2="22"/><line x1="2" y1="12" x2="22" y2="12"/><line x1="4.9" y1="4.9" x2="19.1" y2="19.1"/><line x1="19.1" y1="4.9" x2="4.9" y2="19.1"/>'),
  gift: () =>
    svgIcon('<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M5 12v8a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-8"/><line x1="12" y1="8" x2="12" y2="21"/><path d="M12 8H8.5a2.5 2.5 0 1 1 0-5C11 3 12 8 12 8z"/><path d="M12 8h3.5a2.5 2.5 0 1 0 0-5C13 3 12 8 12 8z"/>'),
  party: () =>
    svgIcon('<path d="M4 20l4-10 6 6-10 4z"/><path d="M14 5l1.5-2M19 10l2-1.5M14 10l4-4M18 15l2 1"/>'),
  starBurst: () =>
    svgIcon('<path d="M12 2l2.3 6.2L20.5 7l-4.2 5 4.2 5-6.2-1.2L12 22l-2.3-6.2L3.5 17l4.2-5-4.2-5 6.2 1.2L12 2z"/>'),
  shieldBubble: () =>
    svgIcon('<circle cx="12" cy="12" r="9"/><path d="M8.5 8.5a5 5 0 0 1 5-1.5"/><circle cx="8" cy="10" r="1" fill="currentColor"/>'),
};

export function resolveMetaIcon(iconKey: string, size = 16): string {
  const pathMap: Record<string, string> = {
    shield: '<path d="M12 2l8 4v6c0 5-3.4 9.2-8 10-4.6-.8-8-5-8-10V6l8-4z"/>',
    flame: '<path d="M12 2c1 4-1 6-1 6s4-1 5 4a6 6 0 1 1-10 4c0-3 2-5 3-7 0 0 1 2 2 2 1-3 0-6 1-9z"/>',
    bolt: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
    saw: '<circle cx="12" cy="12" r="4"/><path d="M12 2l2 3 3-1-1 3 3 2-3 2 1 3-3-1-2 3-2-3-3 1 1-3-3-2 3-2-1-3 3 1z"/>',
    wings: '<path d="M12 18L3 9l4-1 5 4 5-4 4 1-9 9z"/><path d="M12 12V4"/>',
    crosshair: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/><line x1="12" y1="2" x2="12" y2="6"/><line x1="12" y1="18" x2="12" y2="22"/><line x1="2" y1="12" x2="6" y2="12"/><line x1="18" y1="12" x2="22" y2="12"/>',
    gear: '<circle cx="12" cy="12" r="3.5"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.2 2.2M16.9 16.9l2.2 2.2M19.1 4.9l-2.2 2.2M7.1 16.9l-2.2 2.2"/>',
    anvil: '<path d="M4 9h16l-2 4h-4v4l3 2H7l3-2v-4H6L4 9z"/>',
    star: '<polygon points="12 2 15 8.5 22 9.3 17 14 18.2 21 12 17.5 5.8 21 7 14 2 9.3 9 8.5 12 2"/>',
    skull: '<path d="M12 3a7 7 0 0 0-7 7c0 2.8 1.5 5 3.5 6.2V20h7v-3.8C17.5 15 19 12.8 19 10a7 7 0 0 0-7-7z"/><circle cx="9.5" cy="10.5" r="1.2"/><circle cx="14.5" cy="10.5" r="1.2"/>',
    crown: '<path d="M3 18L5 7l5 4 2-6 2 6 5-4 2 11H3z"/>',
    fist: '<path d="M6 12V7a2 2 0 0 1 4 0v2h1V6a2 2 0 0 1 4 0v3h1V8a2 2 0 0 1 4 0v6a5 5 0 0 1-5 5H9a4 4 0 0 1-3-7z"/>',
    gift: '<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M5 12v8a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-8"/><line x1="12" y1="8" x2="12" y2="21"/><path d="M12 8H8.5a2.5 2.5 0 1 1 0-5C11 3 12 8 12 8z"/><path d="M12 8h3.5a2.5 2.5 0 1 0 0-5C13 3 12 8 12 8z"/>',
    party: '<path d="M4 20l4-10 6 6-10 4z"/><path d="M14 5l1.5-2M19 10l2-1.5M14 10l4-4M18 15l2 1"/>',
    barrel: '<rect x="6" y="4" width="12" height="16" rx="2"/><line x1="6" y1="9" x2="18" y2="9"/><line x1="6" y1="15" x2="18" y2="15"/>',
    bounce: '<path d="M4 18h16"/><path d="M7 15l5-9 5 9"/><path d="M9 12l3-2 3 2"/>',
  };
  return svgIcon(pathMap[iconKey] ?? pathMap.star!, size);
}

export function partSlotIcon(slot: PartSlot): string {
  switch (slot) {
    case 'hull':
      return svgIcon('<path d="M4 13l3-6h10l3 6v4H4v-4z"/><rect x="9" y="4" width="6" height="3"/>', 16);
    case 'chassis':
      return svgIcon('<circle cx="7" cy="16" r="3"/><circle cx="17" cy="16" r="3"/><path d="M4 12h16"/>', 16);
    case 'primary':
      return svgIcon('<rect x="3" y="9" width="11" height="6"/><line x1="14" y1="12" x2="21" y2="12"/><line x1="21" y1="9" x2="21" y2="15"/>', 16);
    case 'secondary':
      return svgIcon('<path d="M4 17l7-7 4 4-7 7H4v-4z"/><path d="M13 8l4-4 3 3-4 4"/>', 16);
    case 'paint':
      return svgIcon('<path d="M12 3a9 9 0 0 0 0 18c1.7 0 2-1.2 1-2.2-1-1 0-2.8 1.5-2.8H17a4 4 0 0 0 0-8 9 9 0 0 0-5-5z"/>', 16);
    case 'pilot':
      return svgIcon('<circle cx="12" cy="8" r="4"/><path d="M5 20a7 7 0 0 1 14 0"/>', 16);
  }
}

export function emblemShapeIcon(shape: EmblemShape): string {
  switch (shape) {
    case 'shield':
      return svgIcon('<path d="M12 3l7 3v5c0 4.5-3 8-7 9-4-1-7-4.5-7-9V6l7-3z"/>', 18);
    case 'circle':
      return svgIcon('<circle cx="12" cy="12" r="8"/>', 18);
    case 'hex':
      return svgIcon('<polygon points="12 3 20 7.5 20 16.5 12 21 4 16.5 4 7.5"/>', 18);
    case 'diamond':
      return svgIcon('<polygon points="12 3 21 12 12 21 3 12"/>', 18);
    case 'chevron':
      return svgIcon('<polygon points="12 3 21 9 21 16 12 21 3 16 3 9"/>', 18);
    case 'banner':
      return svgIcon('<path d="M5 3h14v18l-7-4-7 4V3z"/>', 18);
  }
}

export function emblemGlyphLabel(icon: EmblemIcon): string {
  const labels: Record<EmblemIcon, string> = {
    gear: '齿轮',
    skull: '骸骨',
    bolt: '雷电',
    star: '战星',
    saw: '锯轮',
    fist: '铁拳',
    crosshair: '准星',
    flame: '烈焰',
    anvil: '铁砧',
    wings: '钢翼',
    crown: '王冠',
    none: '无',
  };
  return labels[icon];
}

export function pickupBadgeMeta(kind: PickupKind): { label: string; color: string } {
  switch (kind) {
    case 'repair':
      return { label: 'HP', color: '#7ee081' };
    case 'ammo':
      return { label: 'AMMO', color: '#ffe066' };
    case 'overcharge':
      return { label: 'DMG+', color: '#ff7034' };
    case 'rapid_fire':
      return { label: 'ROF+', color: '#5ee3ff' };
    case 'scrap':
      return { label: 'SCRAP', color: '#f2a43b' };
    case 'shield_charge':
      return { label: 'SHIELD', color: '#5ee3ff' };
    case 'giant_mech':
      return { label: 'GIANT', color: '#ff8a3d' };
    case 'shrink_ray':
      return { label: 'MINI', color: '#b87cff' };
    case 'spring_boots':
      return { label: 'SPRING', color: '#7dff9b' };
    case 'homing_flock':
      return { label: 'ROCKET', color: '#ff5d73' };
    case 'banana_trap':
      return { label: 'BANANA', color: '#ffe14d' };
    case 'disco_balls':
      return { label: 'DISCO', color: '#ff66d9' };
    case 'anvil_rain':
      return { label: '100T', color: '#a8b8c8' };
    case 'swap_blink':
      return { label: 'SWAP', color: '#63f5ff' };
    case 'party_drone':
      return { label: 'DRONE', color: '#80f5b5' };
    case 'jackpot_star':
      return { label: 'STAR', color: '#ffd93d' };
  }
}

export function escapeHtml(input: string): string {
  return input
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
