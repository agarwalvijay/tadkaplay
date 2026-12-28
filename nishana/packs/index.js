import desi from './desi.js';
import bollywood from './bollywood.js';
import india from './india.js';
import { SIZES, placeToTile } from '../public/board.js';

const rang = { id: 'rang', type: 'rang', name: 'Rang', emoji: '🎨', description: 'Shades of colour, no colour names allowed' };
export const PACKS = [desi, bollywood, rang, india];

const COLOUR_NAMES = ('red orange yellow green blue purple violet pink brown black white grey gray indigo cyan magenta '
  + 'lal laal narangi peela pila hara neela nila jamuni baingani gulabi bhura kala kaala safed').split(' ');

export const listPacks = () => PACKS.map(({ id, name, emoji, description }) => ({ id, name, emoji, description }));
export const getPack = (id) => PACKS.find((p) => p.id === id) || null;

// `count` rounds of this pack: { board (public), target, label, banned }.
export function dealRounds(pack, count, shuffle) {
  const size = SIZES[pack.type];
  const rnd = () => Math.floor(Math.random() * size);
  const source = pack.boards || pack.places || [null];
  let deck = [];
  return Array.from({ length: count }, () => {
    if (!deck.length) deck = shuffle(source);
    const item = deck.pop();
    if (pack.type === 'map') {
      return {
        board: { type: 'map', topic: 'India' }, target: placeToTile(item.lon, item.lat),
        label: item.name === item.state ? item.name : `${item.name}, ${item.state}`, banned: [item.name, item.state, ...item.also],
      };
    }
    return {
      board: pack.type === 'rang' ? { type: 'rang', topic: 'Rang' } : { type: 'axes', ...item },
      target: { x: rnd(), y: rnd() }, label: '',
      banned: pack.type === 'rang' ? COLOUR_NAMES : [...item.x, ...item.y],
    };
  });
}

const words = (s) => s.toLowerCase().split(/\s+/).map((w) => w.replace(/[^\p{L}\p{M}\p{N}]/gu, '')).filter(Boolean);

// Why this clue isn't allowed, or null if it's fine.
export function clueProblem(text, maxWords, banned) {
  const said = words(text);
  if (!said.length) return 'Type a clue first.';
  if (said.length > maxWords) return maxWords === 1 ? 'Only one word for the first clue!' : `Only ${maxWords} words!`;
  const tooClose = banned.flatMap(words).filter((b) => b.length > 2 && b !== 'and');
  // whole word, or (for longer words) the start of it: "Jaipur" also rules out "Jaipuri"
  const hit = said.find((w) => tooClose.some((b) => w === b || (b.length > 4 && w.startsWith(b))));
  return hit ? `“${hit}” gives it away. Try another word!` : null;
}
