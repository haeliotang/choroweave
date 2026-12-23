# ADR-16 — Landing precedence: the target world decides, `anchor.spawnNode` selects

- **Status:** accepted (2026-12-24); specification text only, no runtime change
- **Decide before:** SHP v0.1 final freeze (G0 review target 2027-01-25)
- **Resolves:** open question 1 of [`ADR-15`](ADR-0015-portal-anchor-and-spawn-facing.md)
- **Applies to:** SHP v0.1 §5.4, §5.5, §6.4, §7.5 in [`docs/04`](../04-spatial-hyperlink-protocol.md)

## Context

ADR-15 settled what `portals[].anchor` means: a suggested landing pose in the target world. It left open when that suggestion is used. The text before this ADR did not answer it:

| Source | What it says |
|---|---|
| §6.4 rule 3 | `anchor` is a suggestion; the target MAY ignore it and fall back to its own `spawn`. This implies `anchor` is normally used. |
| §6.4 rule 4 | Target `spawn` > portal `anchor` > scene origin. `spawn` is a required field, so read literally `anchor` is never used. |
| §7.5 request | `to` carries `spawnNode` only. The target node never receives `anchor.position` or `rotationY`, so it cannot judge them. |
| §7.5 response | `spawn: {position, rotationY}` is the pose the node assigns, but §6.4 does not rank it. |
| §1 | A static host with no `/portal/arrive` is a valid world, so a rule that needs a server is not enough. |

Two implementers can follow the text and land visitors in different places.

The P0 viewer always lands at the target's `spawn` and never reads `anchor`. The P0 node's `/arrive` response has no `spawn`, and neither P0 world contains an `OMI_spawn_point` node.

## Options

| | L1. `spawn` always wins | L2. `anchor` pose wins unless the node overrides it | **L3. Target decides; `spawnNode` selects (recommended)** |
|---|---|---|---|
| Rule | Keep rule 4, delete rule 3 | Node response > `anchor` pose > `spawn` | Node response > declared spawn node named by `anchor.spawnNode` > `spawn` |
| Several entrances per world | Not possible | Possible, at any coordinates | Possible, at entrances the target declares |
| Who controls placement | Target | Source, on every static host | Target |
| Main risk | `anchor` is required but has no effect | A source can place visitors past a gate or inside geometry; coordinates go stale when the target changes | Targets must mark extra entrances with `OMI_spawn_point` |
| Signed example | Valid; its `[0, 0, 2]` has no effect | Valid; lands at `[0, 0, 2]` | Valid; lands at the target's `spawn_default` |
| 22 cases, schemas | Unchanged | Unchanged | Unchanged; one description could be clearer |
| External implementers | Simplest | Must check collisions for untrusted coordinates | Landing at `spawn` is always conformant; honouring `spawnNode` is optional |
| P0 viewer / RC | No change | Viewer change: **new RC** | No change |

Removing `anchor` altogether was not considered further: it is a required field of a candidate-frozen extension and is part of the signed example.

## Decision

Adopt **L3**. A portal is authored by the source world, which the target may not know or trust. The source may ask for an entrance by name; only the target defines where entrances are.

### Normative text, replacing §6.4 rules 3 and 4

> 3. **Landing order.** A reader places the visitor at the first of these that is available:
>    1. the `spawn` returned by `/portal/arrive`;
>    2. the target-scene node named by `anchor.spawnNode`, if that node carries `OMI_spawn_point`;
>    3. the target world's own `spawn`, resolved by rules 1 and 2.
>
>    Step 2 is OPTIONAL in v0.1: a reader that goes directly to step 3 is conformant. An unknown or undeclared `spawnNode` is not an error; continue with step 3. Nodes MUST NOT return a distinguishable error for it.
> 4. `anchor.position` and `anchor.rotationY` are informative, for previews and authoring tools. Readers MUST NOT place the visitor from them. In no case may a player be placed inside a collider.

§5.4 and §5.5 keep their meaning; "suggested landing pose" gains a reference to this order.

### Changes made with this decision

1. Replace the two rules in both language versions of `docs/04`.
2. State in §7.5 that the response `spawn` follows the facing convention of §5.5 and is step 1 of the landing order.
3. Add this decision to the ADR table in `docs/02` and mark open question 1 of ADR-15 as resolved.

## Impact

- **Runtime and RC:** none. The viewer already lands at step 3, and P0 has nothing for steps 1 or 2 to use. The runtime paths stay identical to `f8d19a0`, so `p0-rc5` and its evidence remain valid.
- **Protocol text:** `docs/04` changes after the `p0-rc5` tag. `docs/p0-rc.md` §6 also freezes protocol files, so the change was made only after explicit maintainer acceptance, although no runtime file changes. The copy of `docs/04` inside the tag keeps the old wording. Issue #1 needs no new test instructions.
- **Schemas:** `schemas/` is in the RC baseline diff. A clearer description for `anchor.position` should wait for the next RC that is needed anyway.
- **Signed example:** unchanged, signature stays valid.
- **Migration:** none for manifests. A reader that lands visitors at `anchor.position` must stop doing so; none is known.
- **Privacy:** an unknown `spawnNode` must not produce a distinct error, so a source cannot probe a target's scene through `/portal/arrive`.

## Evidence

| Claim | Grade |
|---|---|
| Spec wording, required fields and the `/portal/arrive` fields: read from `docs/04` and `schemas/` at `p0-rc5` | A |
| P0 viewer lands at `spawn` and does not read `anchor`; P0 `/arrive` returns no `spawn`: read from `main.js` and `serve-node.mjs` at `p0-rc5` | A |
| P0 scenes contain no `OMI_spawn_point`: the world builder writes only `CHW_portal` | A |
| Letting the source choose coordinates is a practical risk to targets | C |
| No existing reader lands at `anchor.position`: none known, but absence cannot be proven | C |

## Review signals

- Target authors want arbitrary landing coordinates from trusted sources: consider an opt-in on the target side, not a change to this order.
- `OMI_spawn_point` changes or is replaced: revisit step 2.
- Several independent readers implement step 2: make it a SHOULD in a later minor version and add a conformance case.
