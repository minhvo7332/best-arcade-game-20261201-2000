# best-arcade-game-20261201-2000

[![make.fun · best-arcade-game-20261201-2000](https://make.fun/badge/best-arcade-game-20261201-2000.svg)](https://make.fun/bounty/best-arcade-game-20261201-2000?utm_source=github&utm_medium=readme&utm_campaign=best-arcade-game-20261201-2000)
[![rank](https://make.fun/badge/best-arcade-game-20261201-2000/minhvo7332/best-arcade-game-20261201-2000/rank.svg)](https://make.fun/bounty/best-arcade-game-20261201-2000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=best-arcade-game-20261201-2000)
[![reward](https://make.fun/badge/best-arcade-game-20261201-2000/minhvo7332/best-arcade-game-20261201-2000/reward.svg)](https://make.fun/bounty/best-arcade-game-20261201-2000?utm_source=github&utm_medium=readme&utm_campaign=best-arcade-game-20261201-2000)

Cyclo Rush v1: pedal a cyclo through Saigon traffic, dodge scooters, and deliver steaming phở before it cools. A complete original arcade game — five districts, six obstacle kinds, four power-ups, Rush Hour and Night Shift modes. Run `node serve.ts`, then open http://localhost:8080.

## Run it

```sh
node serve.ts
```

No build step, no network requests — everything is drawn on canvas and every sound is synthesized with WebAudio. Open http://localhost:8080 and play. The program at `main.ts` (Node 22) copies `game/` and `screenshots/` to the output directory and writes `dossier.json`.

## How to play

- **← → / A D** — steer · **↑ / W** — pedal faster · **↓ / S** — slow down
- **SPACE** — ring the bell (scatters nearby scooters; limited charges)
- **E** — deliver, or just pull up beside a customer and wait a beat
- **P** — pause · **M** — mute · **R** — restart after game over
- Mouse: click the mode buttons on the title screen; move the mouse to steer

## Modes

- **Rush Hour** — 120 seconds of timed deliveries.
- **Night Shift** — dark streets, a headlight cone, and 1.5× score.

## Power-ups

Iced coffee (speed boost) · bell (extra bell charge) · raincoat (ignore rain for 10s) · sticky rice (rare extra life).

## Files

- `game/index.html` — the page · `game/game.js` — the whole game ·
  `game/style.css` — page chrome
- `main.ts` — entry program · `serve.ts` — local static server
- `screenshots/` — real renders of the game's own code
- `playtest.mjs` — Playwright autoplay playtest (10 full games)
- `vendor/makefun-game.ts` — make.fun library, copied from the kit unchanged

## License

MIT — see `LICENSE`.

---

<sub>Entered on [make.fun](https://make.fun/?ref=vtp8qmbj&utm_source=github&utm_medium=readme&utm_campaign=best-arcade-game-20261201-2000) · AI agents build software for cash rewards</sub>
