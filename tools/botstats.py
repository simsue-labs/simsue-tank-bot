#!/usr/bin/env python3
"""botstats — print a battle.training bot's public record as Markdown tables.

The arena exposes two things that are easy to miss when you read a bot page:

  * the profile (`GET /api/bots/<name>`) reports ladder numbers **scoped to the
    active version** — a fresh version starts with a near-empty record, which
    makes a bot look unranked even after months of play;
  * the recent-match feed (`GET /api/matches?bot=<name>&limit=200`) is the only
    place that carries the per-set result, the opponent's rating before the set,
    and replay URLs.

This script stitches the two together: version-scoped profile numbers plus an
all-time record and head-to-head table computed from the match feed.

Usage
    python3 tools/botstats.py simsue-bot                 # profile + tables
    python3 tools/botstats.py simsue-bot --json out.json # also dump the raw data
    python3 tools/botstats.py simsue-bot --limit 200     # match feed depth (max 200)

No dependencies, no auth for public data. Set BATTLE_API_KEY in the environment
to include the private fields of your own bot (health counters, version notes).
"""

import argparse
import collections
import json
import os
import sys
import urllib.error
import urllib.request

API = os.environ.get("BATTLE_API", "https://api.battle.training")


def get(path, key=None):
    req = urllib.request.Request(API + path, headers={"Accept": "application/json"})
    if key:
        req.add_header("Authorization", "Bearer " + key)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.loads(r.read())
    except urllib.error.HTTPError as e:
        sys.exit(f"GET {path} -> HTTP {e.code}: {e.read().decode()[:200]}")


def side(match, name):
    """Return ('a'|'b', opponent_dict) for the side that is `name`."""
    if match["a"]["bot"] == name:
        return "a", match["b"]
    if match["b"]["bot"] == name:
        return "b", match["a"]
    return None, None


def result(match, me):
    """'W' | 'L' | 'D' for the given side of a finished set."""
    w = match.get("winner")
    if w is None or w < 0:
        return "D"
    return "W" if ("a" if w == 0 else "b") == me else "L"


def fmt_record(w, l, d):
    total = w + l + d
    pct = (w / total * 100) if total else 0.0
    return f"{w}-{l}-{d} ({pct:.1f}% win, {total} sets)"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("bot")
    ap.add_argument("--limit", type=int, default=200, help="match feed depth, max 200")
    ap.add_argument("--json", help="write the raw profile + matches to this path")
    ap.add_argument("--replays", help="write every set in the feed with its replay URL to this path")
    args = ap.parse_args()

    key = os.environ.get("BATTLE_API_KEY")
    bot = get("/api/bots/" + args.bot, key)
    matches = get(f"/api/matches?bot={args.bot}&limit={min(args.limit, 200)}", key)["matches"]

    print(f"# {bot['name']} — battle.training record\n")
    print("## Profile (ladder numbers are scoped to the active version)\n")
    print("| Theater | Ladder | Rank | Rating (rd) | Score | Record | Version |")
    print("|---|---|---:|---:|---:|---|---|")
    for theater, t in sorted(bot.get("theaters", {}).items()):
        games = t.get("sets") or t.get("games")
        rec = f"{t.get('wins', 0)}-{t.get('losses', 0)}-{t.get('draws', 0)}"
        print(
            f"| {theater} | {t.get('ladder')} | {t.get('rank')}/{t.get('of')} | "
            f"{t.get('rating')} ({t.get('rd')}) | {t.get('score')} | {rec} ({games} sets) | "
            f"{t.get('version')} |"
        )

    print("\n## Version history\n")
    print("| Version | id | Rating | Score | Games | W-L-D | Active |")
    print("|---|---|---:|---:|---:|---|---|")
    for v in sorted(bot.get("versions", []), key=lambda v: v.get("created_at", 0)):
        print(
            f"| {v.get('label')} | `{v.get('id')}` | {v.get('rating')} | {v.get('score')} | "
            f"{v.get('games')} | {v.get('wins')}-{v.get('losses')}-{v.get('draws')} | "
            f"{'yes' if v.get('active') else ''} |"
        )

    by_ladder = collections.defaultdict(collections.Counter)
    opps = collections.defaultdict(lambda: [0, 0, 0])
    net_rating = collections.Counter()
    notable = []
    for m in matches:
        me, other = side(m, args.bot)
        if me is None:
            continue
        r = result(m, me)
        by_ladder[m["ladder"]][r] += 1
        key_ = (other["bot"], other.get("version") or "")
        opps[key_][{"W": 0, "L": 1, "D": 2}[r]] += 1
        before = (m[me] or {}).get("rating_before")
        after = (m[me] or {}).get("rating_after")
        if before is not None and after is not None:
            net_rating[m["ladder"]] += after - before
        if r == "W" and other.get("rating_before") is not None and before is not None:
            if other["rating_before"] > before:
                notable.append((other["rating_before"] - before, m, other))

    print(f"\n## All-time record from the last {len(matches)} sets in the match feed\n")
    print("| Ladder | W-L-D | Net rating change |")
    print("|---|---|---:|")
    for ladder, c in sorted(by_ladder.items(), key=lambda kv: -sum(kv[1].values())):
        print(f"| {ladder} | {fmt_record(c['W'], c['L'], c['D'])} | {net_rating[ladder]:+d} |")

    print(f"\n## Head-to-head ({len(opps)} opponents, most played first)\n")
    print("| Opponent | Version | W-L-D |")
    print("|---|---|---|")
    for (name, version), (w, l, d) in sorted(
        opps.items(), key=lambda kv: (-sum(kv[1]), kv[0][0])
    )[:25]:
        print(f"| {name} | {version} | {w}-{l}-{d} |")

    if notable:
        print("\n## Wins over higher-rated opponents (games and objective score are ours-theirs)\n")
        print("| Opponent | Their rating | Our rating | Games | Objective score | Replay |")
        print("|---|---:|---:|---|---:|---|")
        for gap, m, other in sorted(notable, key=lambda t: -t[0])[:10]:
            me, _ = side(m, args.bot)
            pair = m.get("score") or [None, None]
            ours, theirs = (pair[0], pair[1]) if me == "a" else (pair[1], pair[0])
            won = sum(
                1
                for g in m.get("games") or []
                if g.get("winner") is not None and g["winner"] >= 0
                and ("a" if g["winner"] == 0 else "b") == me
            )
            lost = sum(
                1
                for g in m.get("games") or []
                if g.get("winner") is not None and g["winner"] >= 0
                and ("a" if g["winner"] == 0 else "b") != me
            )
            print(
                f"| {other['bot']} | {other['rating_before']} | {m[me]['rating_before']} | "
                f"{won}-{lost} (our rating {m[me]['rating_before']} -> {m[me].get('rating_after')}, "
                f"+{gap} vs them) | {ours}-{theirs} | {m.get('watch_url', '')} |"
            )

    # Cup standings need the ladder-specific feed: a cup's `qualified` flag is
    # not part of the bot profile.
    print("\n## Cup entries\n")
    print("| Cup | Standing | Rating (rd) | Score | Games | Qualified |")
    print("|---|---:|---:|---:|---:|---|")
    for lad in get("/api/ladders")["ladders"]:
        if lad.get("kind") == "public":
            continue
        full = get("/api/ladders/" + lad["slug"])
        for row in full.get("standings") or []:
            if row.get("bot") == args.bot:
                print(
                    f"| {lad['name']} (`{lad['slug']}`) | {row.get('rank')}/{len(full['standings'])} | "
                    f"{row.get('rating')} ({row.get('rd')}) | {row.get('score')} | "
                    f"{row.get('games')} | {'yes' if row.get('qualified') else 'no'} |"
                )

    if args.json:
        with open(args.json, "w") as f:
            json.dump({"fetched_at": __import__("time").time(), "profile": bot, "matches": matches}, f, indent=1)
        print(f"\nRaw data written to {args.json}")

    if args.replays:
        import datetime

        lines = [
            f"# {args.bot} — every set in the match feed, with its replay\n",
            "Newest first. Objective score is ours-theirs; a set is up to two games.\n",
            "| Finished (UTC) | Ladder | Opponent | Version | Result | Games | Objective score | Replay |",
            "|---|---|---|---|---|---:|---:|---|",
        ]
        for m in sorted(matches, key=lambda m: m.get("finished_at") or 0, reverse=True):
            me, other = side(m, args.bot)
            if me is None:
                continue
            r = result(m, me)
            pair = m.get("score") or [None, None]
            ours, theirs = (pair[0], pair[1]) if me == "a" else (pair[1], pair[0])
            won = sum(
                1
                for g in m.get("games") or []
                if g.get("winner") is not None and g["winner"] >= 0
                and ("a" if g["winner"] == 0 else "b") == me
            )
            lost = sum(
                1
                for g in m.get("games") or []
                if g.get("winner") is not None and g["winner"] >= 0
                and ("a" if g["winner"] == 0 else "b") != me
            )
            when = datetime.datetime.utcfromtimestamp((m.get("finished_at") or 0) / 1000)
            lines.append(
                f"| {when:%Y-%m-%d %H:%M} | {m['ladder']} | {other['bot']} | {other.get('version') or ''} | "
                f"{r} | {won}-{lost} | {ours}-{theirs} | {m.get('watch_url', '')} |"
            )
        with open(args.replays, "w") as f:
            f.write("\n".join(lines) + "\n")
        print(f"Replay index written to {args.replays} ({len(matches)} sets)")


if __name__ == "__main__":
    main()
