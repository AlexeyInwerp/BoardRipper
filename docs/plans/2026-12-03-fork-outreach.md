# Fork outreach — the issue to open after the release that ships the fork work

Open **one** issue on AlexeyInwerp/BoardRipper after the release; the three
@mentions are the only channel that reaches all of them (none opened an issue
or PR). GitHub writes are blocked in auto mode on this machine, so this is for
Alexey to post (or to grant for one call):

```
gh issue create --repo AlexeyInwerp/BoardRipper \
  --title "Work adopted from forks — thank you" \
  --body-file docs/plans/2026-12-03-fork-outreach.md
```

(the body is everything below the rule; replace v0.54.0)

---

@IvanLev, @rilya888, @ampereFX — your branches were found in a survey of all
BoardRipper forks, reviewed, and landed in **v0.54.0**:

- **@IvanLev** (`claude/altium-component-comment-wvcq27`): the Altium Regions6
  fix and the paste/mask pads rule cherry-picked as they were; the
  PrimitiveParameters reader (part number + manufacturer) adapted onto our
  `meta.serial` convention; your Search-tab sort/group with
  `part-list-order.ts` and its tests, the UI re-done in our controls; the
  "routing follows the side" setting on by default, the left-right flip as a
  setting with the old default kept.
- **@rilya888** (`assistant/deeplink`): `?board=&net=` cherry-picked and
  extended with `file`, `part`, `pin` and `side`
  (docs/specs/2026-12-03-deep-link.md). The `/nets` export and `?client=`
  were left out — they serve your catalog consumer, and MCP `list_nets`
  covers the need here.
- **@ampereFX** (`feature/board-markers`): markers became **spot rows in
  worklists** — your board identity (file key + geometry hash) and sub-board
  extraction taken with tests; the Markers tab and IndexedDB store were not,
  since the worklist document already syncs, exports and steps
  (docs/specs/2026-12-03-worklist-spot-rows.md). The photo overlay is specced
  with your branch as the reference implementation
  (docs/specs/2026-12-03-photo-overlay-design.md); a go/no-go is pending.

Credit is in README ▸ Credits & references and in THIRD_PARTY.md; cherry-picks
carry your authorship.

**Next time, please open an issue or a pull request against this repo**, even
for a draft. A fork on its own is invisible until someone goes looking — these
were found weeks after they were pushed — and a PR gets a review and a faster
path in. Cherry-picks keep your authorship either way.
