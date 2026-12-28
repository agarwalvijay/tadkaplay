// ===========================================================================
//  Board geometry + colours, shared by the server, the big screen and phones so
//  a tile means the same thing everywhere. Tiles are { x, y }: x runs left →
//  right, y runs top → bottom. No DOM in here (the server imports it).
// ===========================================================================
export const SIZES = { axes: 10, rang: 12, map: 12 };

// How many rings apart two tiles are (diagonals count as one).
export const ringsApart = (a, b) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));

// ---- India map: lon/lat → 0..100 on a square board ------------------------
const LON0 = 82.75, LAT0 = 21.9, SPAN = 32.4; // degrees of latitude across the board
const SQUASH = Math.cos((LAT0 * Math.PI) / 180); // a degree of longitude is shorter up here
export const project = (lon, lat) => ({
  px: 50 + ((lon - LON0) * SQUASH * 100) / SPAN,
  py: 50 - ((lat - LAT0) * 100) / SPAN,
});
export function placeToTile(lon, lat) {
  const n = SIZES.map;
  const { px, py } = project(lon, lat);
  return { x: Math.floor((px * n) / 100), y: Math.floor((py * n) / 100) };
}

// ---- tile background ------------------------------------------------------
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
const CORNERS = { tl: [76, 201, 240], tr: [255, 93, 143], bl: [38, 70, 160], br: [255, 170, 50] };

export function tileColor(type, x, y) {
  const n = SIZES[type];
  if (type === 'rang') return `hsl(${x * (360 / n)} ${84 - y * 1.5}% ${91 - y * 6.6}%)`;
  if (type === 'map') return 'transparent';
  const u = x / (n - 1), v = y / (n - 1);
  return `rgb(${mix(mix(CORNERS.tl, CORNERS.tr, u), mix(CORNERS.bl, CORNERS.br, u), v).join(',')})`;
}
