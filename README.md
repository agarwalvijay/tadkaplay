# 🌶️ Tadka Play

Homemade party games with a desi twist — host on the big screen, everyone plays on their phones. Live at **[tadkaplay.com](https://tadkaplay.com)**.

A single Node server (`server.js`) serves the landing hub **and** every game in one process. Each game mounts under its own URL prefix + Socket.IO namespace.

## Games
- **Word Combos** — `/wordcombos/host` — a fast word-search party game (host screen + phone controllers).
- **Nishana** — `/nishana/host` — one secret tile, two clues, closest pins win. The host picks the board: Desi Life, Bollywood, Rang (colours) or India Map.
- …and ten more: see `games.js`.

## Run locally
```bash
npm install
( cd wordcombos && npm install )
npm start            # http://localhost:8080
```
- Hub: `http://localhost:8080`
- Word Combos host: `http://localhost:8080/wordcombos/host`

Set `PORT` to change the port (e.g. `PORT=3000 npm start`).

## Test
```bash
npm test             # everything: sessions/reconnects + a full playthrough of every game
npm run build        # nothing to compile; checks scripts parse, the server boots and pages load
```

## Rooms, sessions, reconnects
`shared/lobby.js` (server) and `public/shared/session.js` (browser) own all of it; games never touch sockets' identity.
- Phases: use `api.after(fn, ms)`, not `setTimeout`. End a phase early with `api.everyoneIn(answers)`, not by comparing counts.
- Rejoining: return `{ event, data, resume }` from `stateForJoiner` / `stateForHost`, where `resume` is that viewer's own progress. In the browser, draw screens with `onScreen(event, show)` and restore from `data.resync`.
- Rooms live in memory, so a restart (including every deploy) ends the games in progress.

## Add a game
1. Create a mountable module built on `GameServer` (see `bluff/mount.js`).
2. Mount it in `server.js`.
3. Add an entry to the `GAMES` array in `games.js`.

## Deploy
Push to `main` → GitHub Actions runs **Test · Sessions**, **Test · Games** and **Build** side by side. Only if all pass does **Deploy** rsync the bundle to the GCP box, run `scripts/server-deploy.sh` there (its own Node 24 via nvm, `npm ci`), and reload it under **pm2** (`ecosystem.config.cjs`), behind nginx. See `.github/workflows/deploy.yml`.

## Credits
Nishana's India map is simplified from [States](https://github.com/datameet/maps/tree/master/States) by the [DataMeet India community](http://datameet.org/), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
