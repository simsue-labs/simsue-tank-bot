# Lineage: v1 to v10

Every version below was uploaded to the same account and played on the public ladder and the Payday December Cup. "Local" numbers come from the arena's own simulator and local-test harness (same engine, same ruleset), not from a reimplementation. Local numbers are the ones that misled us at least once, so they are kept next to the field results.

| Version | Uploaded | Draft | Local test | Field note |
|---|---|---|---|---|
| v1 | 5 Dec | 3× MBT | 64.6% over 240 games vs house bots | First real bot; won 1 of 3 public sets |
| v2 | 5 Dec | 3× MBT | 73.6% over 360 games (nature 78.2 / city 64.6 / bridge 70.8) | Whole squad holds the centre |
| v3 | 5 Dec | 3× MBT | 74.7%; 65–70% vs a missile+drone mirror (v2: 53%) | Anti-launcher charge added |
| v4 | 5 Dec | 3× MBT | 67.2%; 53.3% head-to-head vs v1 | v1's spread doctrine restored, wall-turn fix |
| v5 | 5 Dec | 3× MBT | 58.9%; 67.5% vs missile+drone squads | Blind raid; lost 0-2 to house-hunter in the field |
| v6 | 5 Dec | 3× MBT | 67.2%; 53.3% vs v1; wall-blocked orders 0.7% (v1: 4.4%) | v4 restored, blind raid removed |
| v7 | 5 Dec | 3× MBT | 89.7% over 360 games; 80.8% vs v1 | Big jump: 480 hp of tanks at 3.5 tiles/s closes on a 3.0 tiles/s missile team |
| v8 | 6 Dec | 2× missile + 2× drone | Beat the v7 list 29-3 (90.6%) over 400 games | Failed in the field: 376 and 0 objective points in two sets, 179 interrupted ticks in one game |
| v9 | 6 Dec | 3× MBT | 87.5% over 160 games, 0 timeouts | v7 restored; reached 1425 after 70 public games |
| v10 | 7 Dec | 3× MBT | 89.4% over 160 official local-test games (143-17); 91.3% over 240 games vs the house pool; 57.3% head-to-head vs v9 over 400 games | Front-armour angling + 14-tile standoff |

## v10 in detail

The 7 December cup losses shared one shape: the bot lost 0 hulls and still lost the objective race (for example 25,020 to 8,542 on a hill-locked map). Replay state tracking showed two causes.

1. **Only one hull contested the centre.** The enemy put two hulls on the weight-4 point and farmed it at 4 points per tick while our single hull stopped at 18 tiles, outside the 6-tile capture ring, for most of the game.
2. **Hulls took fire on the flank.** With no facing logic, a stationary hull presented its side (35 damage) or rear (41) to a 45-damage shell instead of its front plate (25).

Two changes, both on by default:

- `faceThreat`: a hull that is standing still turns its hull toward the nearest threat. The turret keeps its own aim, so nothing is lost in fire output.
- `retreatFactor` 0.75 → 0.85: the break-off now starts at 14 tiles instead of 12.4, which keeps the duel in the 14–18 tile band with the front plate facing the shooter.

Measured after the change: 229-171 (57.3%) head-to-head against v9 over 400 games (nature 56.9% / city 53.3% / bridge 67.4%), 89.4% on the official local test (160 games), 91.3% against the house pool (240 games). Upload smoke: 3 maps, 0 failures, 0 timeouts, 0 exceptions, 0.3% blocked orders on city, 0.9% on bridge.

## Variants that measured worse and were not uploaded

| Variant | What it did | Local result |
|---|---|---|
| `anchorSite` | Hull never leaves its assigned point | 48.1% vs the active policy |
| `duoMain` | Two hulls always hold the main point | 47.5% |
| `mbtKite` | Kite inside the capture ring | 37.5% |
| `hillContest` | Send two hulls to break a solo enemy hold | 54.8% in self-play; code kept, default off |

## What the numbers taught us

- **Local self-play is not the ladder.** v8's 90.6% head-to-head turned into a bot that could not stand on a point. The cup rewards objective points and surviving the tick budget, not duels.
- **Rating is version-scoped.** Every upload resets the visible ladder record, which makes a new version look unranked (v10: 9 sets, rd 175) even when the underlying policy is the strongest so far.
- **Draws are the plurality of results.** 111 of 283 cup games ended level. In this ruleset an even draft on symmetric ground usually means both squads hold one flank and the centre resets, so most of the remaining upside is in the first 500 ticks, before the centre opens.
