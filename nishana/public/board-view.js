// Draws a Nishana board (see board.js for what a tile means).
import { SIZES, tileColor } from './board.js';
import { INDIA } from './india.js';

const div = (cls) => { const d = document.createElement('div'); d.className = cls; return d; };

export function boardView(el, { onTap } = {}) {
  let size = 10, drawn = '', tappable = false;
  const at = (node, { x, y }, dx = 0, dy = 0) => {
    node.style.left = `${((x + 0.5 + dx) / size) * 100}%`;
    node.style.top = `${((y + 0.5 + dy) / size) * 100}%`;
    return node;
  };
  let layer = null, pick = null;

  function ends(...labels) {
    const row = div('ends');
    labels.forEach((text, i) => {
      const s = document.createElement('span');
      s.className = labels.length === 1 ? 'mid' : ['left', 'mid', 'right'][i];
      s.textContent = text;
      row.append(s);
    });
    return row;
  }

  return {
    draw(board) {
      const key = JSON.stringify(board);
      if (key !== drawn) {
        drawn = key;
        size = SIZES[board.type];
        el.className = `board ${board.type}`;
        el.style.setProperty('--n', size);
        const area = div('area');
        if (board.type === 'map') {
          area.innerHTML = `<svg class="map" viewBox="0 0 100 100" aria-hidden="true">${INDIA.map((d) => `<path d="${d}"/>`).join('')}</svg>`;
        }
        const tiles = div('tiles');
        for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
          const t = document.createElement('i');
          t.style.background = tileColor(board.type, x, y);
          tiles.append(t);
        }
        layer = div('layer');
        area.append(tiles, layer);
        area.onclick = (e) => {
          if (!tappable) return;
          const r = area.getBoundingClientRect();
          const cell = (v) => Math.max(0, Math.min(size - 1, Math.floor(v * size)));
          onTap?.({ x: cell((e.clientX - r.left) / r.width), y: cell((e.clientY - r.top) / r.height) });
        };
        el.replaceChildren(...(board.type === 'axes'
          ? [ends(`▲ ${board.y[1]}`), area, ends(`◀ ${board.x[0]}`, `▼ ${board.y[0]}`, `${board.x[1]} ▶`)]
          : [area]));
      }
      layer.replaceChildren();
      pick = null;
    },
    tappable(yes) { tappable = yes; el.classList.toggle('can-tap', yes); },
    // pins sharing a tile fan out a little so each one stays visible
    pins(list, myId) {
      const seen = {};
      for (const p of list) {
        const k = `${p.x},${p.y}`, i = (seen[k] = (seen[k] ?? -1) + 1);
        const node = div(`pin${p.n === 1 ? ' old' : ''}${p.id === myId ? ' mine' : ''}`);
        node.textContent = p.avatar?.emoji || '📍';
        node.style.background = p.avatar?.color || '#888';
        const a = i * 2.4, spread = i ? 0.3 : 0;
        layer.append(at(node, p, Math.cos(a) * spread, Math.sin(a) * spread));
      }
    },
    pick(tile) {
      pick ??= layer.appendChild(div('pick'));
      at(pick, tile);
    },
    target(tile, { rings = false } = {}) {
      if (rings) for (const r of ['r2', 'r1']) layer.append(at(div(`ring ${r}`), tile));
      layer.append(at(div('target'), tile));
    },
  };
}
