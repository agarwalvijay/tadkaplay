# 🌶️ Tadka Play

Homemade party games with a desi twist — host on the big screen, everyone plays on their phones. Live at **[tadkaplay.com](https://tadkaplay.com)**.

A single Node server (`server.js`) serves the landing hub **and** every game in one process. Each game mounts under its own URL prefix + Socket.IO namespace.

## Games
- **Word Combos** — `/wordcombos/host` — a fast word-search party game (host screen + phone controllers).
- _More coming soon._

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
npm test             # sessions/reconnects + a full playthrough of every game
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
Push to `main` → GitHub Actions rsyncs the app to the GCP box, runs `npm ci`, and reloads it under **pm2** (`ecosystem.config.cjs`), behind nginx. See `.github/workflows/deploy.yml`.
