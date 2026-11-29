# Seed dictionaries

`zh-CN.yueqihe.json` — the Simplified Chinese dictionary of the AGPL-3.0 fork
[yueqihe/BoardRipper](https://github.com/yueqihe/BoardRipper) at commit
`c192dd3` (2026-11-13, based on our v0.52.1): 2,172 entries keyed by the
normalised English source text with `{{0}}`-style placeholders. Read by
`node scripts/i18n/import-fork.mjs` (the default source when no clone is
given) every time new keys appear whose English the fork had translated.
Every import lands as state `machine`, `by: fork:yueqihe@c192dd3`: the term
choices are sound, the sentences are machine output and need a vetter.

`instructions.zh-CN.yueqihe.md` — the fork's Chinese start-page text, the
seed for `components/home/instructions.zh-CN.md` (phase 2).

Attribution: THIRD_PARTY.md ▸ "Chinese interface seed".
