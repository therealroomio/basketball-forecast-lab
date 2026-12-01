# Basketball Forecast Lab

Basketball Forecast Lab is a local workspace for making basketball forecasts and evaluating them against recorded outcomes. It includes a black-theme demo with fictional teams, players, and box scores.

## Working example

See the basketball research workflow in the hosted ParlAi app at [parlai.bet](https://parlai.bet/). The HyperFrames videos below show the homepage, the signed-in Board, and how ParlAi presents source coverage.

| Product demo | Launch trailer | Brand reel |
| --- | --- | --- |
| [<img src="docs/media/parlai-product-demo.jpg" width="144" alt="ParlAi product demo preview">][parlai-demo-video] | [<img src="docs/media/parlai-launch-trailer.jpg" width="144" alt="ParlAi launch trailer preview">][parlai-trailer-video] | [<img src="docs/media/parlai-brand-reel.jpg" width="144" alt="ParlAi brand reel preview">][parlai-reel-video] |
| [Play or download the demo (43 s)][parlai-demo-video] | [Play or download the trailer (15 s)][parlai-trailer-video] | [Play or download the reel (22 s)][parlai-reel-video] |

[parlai-demo-video]: https://github.com/therealroomio/basketball-forecast-lab/releases/download/v0.1.0/parlai-product-demo.mp4
[parlai-trailer-video]: https://github.com/therealroomio/basketball-forecast-lab/releases/download/v0.1.0/parlai-launch-trailer.mp4
[parlai-reel-video]: https://github.com/therealroomio/basketball-forecast-lab/releases/download/v0.1.0/parlai-brand-reel.mp4

## Run the demo

Install Node.js 24 and npm 11.20.0, then run:

```sh
git clone https://github.com/therealroomio/basketball-forecast-lab.git
cd basketball-forecast-lab
npm ci
npm run demo
```

Open [localhost:4173](http://127.0.0.1:4173). The demo runs locally from bundled fixtures. After the initial dependency install, it runs offline without an account, a database, or an API key.

1. **Board** — Search or filter the slate, compare stats, and open a player’s forecast details.
2. **Card** — Save a forecast for comparison. Your selections stay in the current browser.
3. **Results** — Compare saved forecasts with the synthetic final box scores.

## Use the engine

`lib/basketball/forecast` exports deterministic forecasting and count-model replay helpers. An input identifies one player and game, the forecast cutoff, a baseline, and any available historical observations.

```ts
import { forecastBasketballHistory } from "./lib/basketball/forecast/index.ts";

const forecast = forecastBasketballHistory({
  target: { playerId: "player-1", eventId: "demo-1", team: "NTH", startsAt: "2026-11-26T00:00:00Z" },
  asOf: "2026-11-25T20:00:00Z",
  baseline: { pts: 18, reb: 6, ast: 5, threes: 2 },
  baselineObservedAt: "2026-11-25T19:00:00Z",
  samples: [],
  coverage: { status: "unavailable", observedAt: null, requestedGames: 0, receivedGames: 0 },
});

console.log(forecast.stats.PTS.point);
```

This example intentionally supplies no game history and returns a baseline-based forecast. Include genuine pregame observations and their original timestamps when using your own dataset. The forecast output includes the source coverage, sample counts, and reasons for uncertainty.

`lib/basketball/evaluation` evaluates archived forecasts against final observations and baselines. It checks identity and observation clocks, keeps the development and holdout periods separate, and reports excluded records. See [the fixtures and tests](tests/) for complete input examples.

## Run the checks

```sh
npm run check
```

This runs TypeScript checks, the model and evaluation tests, and the demo build. Test results describe the checked code and synthetic fixtures. They do not establish predictive accuracy on real games.

## Contribute

For setup and test guidance, see [CONTRIBUTING.md](CONTRIBUTING.md). For private vulnerability reporting, see [SECURITY.md](SECURITY.md).

The source code is released under [Apache 2.0](LICENSE). Dependencies retain their own licenses.
