/** The board's stroke icon: `shapes` in a 24 by 24 box, drawn in the text's own colour, `size`
 * px across, or as wide as its stylesheet rule says without one. */
export const strokeIcon = (shapes, size) =>
  `<svg viewBox="0 0 24 24"${size ? ` width="${size}" height="${size}"` : ''} fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shapes}</svg>`;
