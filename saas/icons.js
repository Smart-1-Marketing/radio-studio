// Shared line icons. Only constant paths are interpolated into the markup.
const strokes = {
  bell:'M18 9a6 6 0 0 0-12 0c0 5-2 6-2 8h16c0-2-2-3-2-8M10 20q2 3 4 0',
  library:'M3 4v16M8 4v16M13 4v16M17 5l4 14',
  people:'M2 20v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0M17 4a4 4 0 0 1 0 7M19 14q3 1 3 5',
  levels:'M4 19V9M10 19V4M16 19v-6M22 19V7',
  search:'M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0M15 15l6 6',
  mic:'M9 6a3 3 0 1 1 6 0v6a3 3 0 0 1-6 0ZM5 11a7 7 0 1 0 14 0M12 19v3M9 22h6',
  plus:'M5 12h14M12 5v14',arrow:'M4 12h16m-6-6 6 6-6 6',back:'M20 12H4m6-6-6 6 6 6', down:'M6 9l6 6 6-6',
  script:'M6 18h3L20 7l-3-3L6 15Zm8-11 3 3M4 21h16',
  tick:'m4 12 5 5L20 6',circle:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0m-13 0 3 3 5-6',
  copy:'M9 9h12v12H9zM15 6V3H3v12h3', send:'M3 10 21 3l-7 18-3-8-8-3Zm8 3L21 3',
  play:'M7 4v16l13-8Z',pause:'M8 5v14M16 5v14',
  favorite:'m12 3 3 6 6 1-4.5 4.5 1 6.5-5.5-3-5.5 3 1-6.5L3 10l6-1Z',
  archive:'M3 4h18v5H3zM5 9v11h14V9m-9 4h4',
  clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2',
  download:'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',sound:'M3 10v4M7 7v10M12 3v18M17 6v12M21 9v6',
  close:'M6 6l12 12M6 18 18 6',message:'M4 4h16v13H9l-5 4V4m4 5h8m-8 4h5',
  history:'M4 11a8 8 0 1 1 2 7m-2-7V5m0 6h6m2-4v5l3 2',
  folder:'M3 6h6l2 2h10v12H3z',menu:'M4 7h16M4 12h16M4 17h16'
};
export function icon(name,size=19) {
  return `<svg aria-hidden="true" class="ui-icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${strokes[name]}"/></svg>`;
}
