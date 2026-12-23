# ADR-15 — Portal anchor means landing pose; `rotationY` 0 faces +Z

- **Status:** accepted (2026-12-24); implemented in `f8d19a0`, the runtime baseline for `p0-rc5`
- **Decide before:** SHP v0.1 final freeze (G0 review target 2027-01-25)
- **Applies to:** SHP v0.1 §5.1, §5.4, §6.1, §6.4, §7.5; the P0 viewer and generated P0 worlds
- **Related:** ADR-02 (World Bundle), ADR-06 (SHP and `CHW_portal`), [`docs/04`](../04-spatial-hyperlink-protocol.md), [`docs/p0-rc.md`](../p0-rc.md) §6

## Context

SHP v0.1 is a candidate freeze. Two fields mean different things in the specification and in the P0 reference viewer. The conflict surfaced on the `research/worldir` branch, when a world authored to the spec was loaded in the viewer: the visitor spawned facing an empty edge, saw the portal prompt at the spawn point, and got no prompt at the door.

### Conflict 1: what `portals[].anchor` locates

| Source | Meaning of `anchor.position` |
|---|---|
| `docs/04` §5.4, §3, §6.4 | A pose in the **target** world (it "maps the target world's spawn point"); `spawnNode` names a target-world node |
| `schemas/spatial-dsl.schema.json` | `anchor.spawnNode` is the target world's spawn node; the portal's own location is the transform of `entity` |
| [`examples/pixel-rooftop/world.json`](../../examples/pixel-rooftop/world.json) (signed) | Target pose: `[0, 0, 2]`, while its door entity stands at `[3.1, 0, -3.6]` |
| [`main.js`](../../apps/playground/src/main.js): `nearPortal`, `frame`, `teleportToPortal` | The door's position in the **source** world |
| [`build-p0-worlds.mjs`](../../scripts/build-p0-worlds.mjs) and `worlds/*/world.json` | Source door position: `[0, 1.1, -4.7]` and `[0, 1.1, 6.6]` |

### Conflict 2: which way `rotationY` points

The spec gives `rotationY` a default of 0 but never states the forward axis or the sign of rotation.

| Source | Horizontal forward for angle θ | 180° faces |
|---|---|---|
| Example README | not stated; "south side of the rooftop, facing north" | north (−Z) |
| Viewer `loadWorld` | `(sin θ, −cos θ)` in (x, z) | south (+Z) |

The viewer's formula is also not a rotation of −Z about +Y in a right-handed system, which would give `(−sin θ, −cos θ)`. It therefore cannot be mapped onto a glTF node rotation, although §6.4 requires `spawn` and a node transform to be interchangeable.

### Measured effect

Camera forward was computed with Babylon.js 9.35.0 using the viewer's own expressions. The prompt radius is 3.4 m.

| World | Faces its door at spawn? | Spawn to `anchor` | Door to `anchor` | Prompt appears |
|---|---|---|---|---|
| Signed example | No, almost directly away | 1.66 m | 6.42 m | at spawn, not at the door |
| P0 `pixel-rooftop` | **No, directly away** | 8.52 m | 0.68 m | at the door |
| P0 `neon-alley` | Yes | 11.82 m | 0.68 m | at the door |

So the facing defect is already visible in the frozen P0 rooftop. Both P0 worlds use `rotationY: 180` although their doors are on opposite sides, so no single convention makes both correct.

### Why the test suites did not catch it

- The 22 cases check only the shape of `anchor`. A P0 manifest with `anchor.position: [9999, 9999, 9999]` and `spawn.rotationY: 77` still scores 22/22.
- The browser E2E uses `teleportToPortal()`, which reads the same field as `nearPortal()`. The two agree with each other whatever the field means.
- Neither P0 GLB contains a node called `neon_door`, the `entity` both manifests name, and neither carries a `CHW_portal` extension. The spec requires both.

## Options

### Conflict 1: portal anchor

| | A1. Change the spec: anchor is the source door | **A2. Change viewer and fixtures (recommended)** | A3. Add a source-side field, e.g. `placement` |
|---|---|---|---|
| Idea | Redefine `anchor`; the landing pose comes only from the target's `spawn` | Door pose comes from the `entity` node; `anchor` stays the suggested landing pose | Keep `anchor` as landing; add an explicit door pose to the manifest |
| Signed example | `anchor` becomes wrong. Its private key was discarded, so a fix needs a new key, a new `author.jwk` and a new signature | Unchanged, signature stays valid | Valid if the field is optional; re-signed with a new key if required |
| 22 cases | Still 22/22 (shape only) | Still 22/22 (shape only) | Still 22/22; the hand-written validator ignores the field |
| Schemas | Descriptions change; `spawnNode` loses its meaning | No structural change | New property in both schemas; existing `additionalProperties: false` validators reject manifests that use it |
| External implementers | Breaks anyone who followed the spec; loses per-portal landing | Spec followers unaffected; anyone who copied the viewer must change | Additive for readers, but two sources for the door pose that can disagree |
| Viewer / RC | Viewer unchanged, but `schemas/` is part of the RC baseline diff: **new RC** | Runtime and worlds change: **new RC** | Runtime, worlds and schemas change: **new RC** |

A1 also duplicates `entity`, which already identifies the door. A3 helps clients that want door positions without loading the scene, but nobody needs that in P0, and it can be added in a later minor version.

### Conflict 2: forward axis

| | B1. Adopt the viewer's behaviour | **B2. 0° faces +Z, right-handed about +Y (recommended)** | B3. Add an explicit direction field |
|---|---|---|---|
| Forward (x, z) | `(sin θ, −cos θ)`; 0° north, 180° south | `(sin θ, cos θ)`; 0° south, 90° +X, 180° north | A vector such as `spawn.forward` |
| Signed example | Wrong: needs `rotationY: 0`, a README change and a new key and signature | Correct as signed; README correct | Re-signed to add the field, or falls back to an undefined `rotationY` |
| 22 cases | Still 22/22 | Still 22/22 | Still 22/22 |
| Schemas | Description only | Description only | New property, plus a precedence rule |
| External implementers | Needs a special conversion from node rotation; conflicts with the +Z front of glTF assets | Same as an ordinary glTF node rotation applied to +Z | Two encodings of one value |
| Viewer / RC | Viewer unchanged; rooftop fixture must become 0: **new RC** | One sign in the viewer; `neon-alley` must become 0: **new RC** | Viewer, schemas and fixtures: **new RC** |

A variant of B1, 0° facing −Z with right-handed rotation, matches the glTF *camera* axis. It still invalidates the signed example, so it has no advantage here over B2.

B2 fits the other evidence. glTF 2.0 states that the front of an asset faces +Z. In the example DSL, the door at `[3.1, 0, -3.6]` has `rotationY: -35`: under B2 it faces into the rooftop, under B1 it faces out of it. `OMI_spawn_point` uses the node's rotation but does not define a forward axis, so SHP has to.

## Decision

Adopt **A2 + B2**: keep the spec's meaning of `anchor`, write down the missing axis convention, and correct the viewer and fixtures.

### Normative text (now `docs/04` §5.5)

> **Coordinates and facing.** Positions are in metres in the glTF coordinate system: right-handed, +Y up. `rotationY` is in degrees, a right-handed rotation about +Y. At 0 the subject faces +Z; at angle θ its horizontal forward is `(sin θ, 0, cos θ)`. This applies to `spawn`, `portals[].anchor` and the `spawn` returned by `/portal/arrive`. When a node supplies the spawn pose, forward is the node's world rotation applied to +Z, projected onto the horizontal plane.
>
> **Portal pose.** A portal's location in the source world is the world transform of the node named by `entity`. `anchor` is a suggested landing pose in the **target** world. Readers MUST NOT use `anchor` to locate the portal in the source world.

| `rotationY` | Forward (x, y, z) |
|---|---|
| 0 | (0, 0, 1) |
| 90 | (1, 0, 0) |
| 180 or −180 | (0, 0, −1) |
| −90 | (−1, 0, 0) |

glTF cameras look along local −Z, so a camera placed at a spawn pose needs an extra half turn, or an explicit look-at target.

### Work required

1. **Spec:** add the text above to both language versions of `docs/04`; add matching schema descriptions with no change to validation.
2. **Viewer:** take the portal pose from the `entity` node in `nearPortal`, `frame` and `teleportToPortal`; use `+cos` in `loadWorld`. If the node is missing, report it and disable the portal instead of falling back to `anchor`.
3. **World builder:** emit a `neon_door` node carrying `CHW_portal` and its own translation and rotation. The builder currently bakes positions into vertices and leaves every node at the origin, so renaming a box is not enough.
4. **Fixture values:**

   | World | `spawn.rotationY` | `portals[0].anchor` (pose in the target) |
   |---|---|---|
   | `pixel-rooftop` | 180 (unchanged) | `[0, 0, -5.2]`, `rotationY: 0` |
   | `neon-alley` | **0** | `[0, 0, 3.8]`, `rotationY: 180` |

5. **`teleportToPortal`:** stand 1.6 m along the door's forward direction. Today it always adds 1.6 to z, which puts the camera behind the alley's return door, outside the floor.
6. **Tests:** in the browser E2E, assert that each world spawns facing its door, that there is no prompt at spawn, and that there is one at the door. Take the expected door pose from the GLB, not from the viewer.

## Impact

### Release

`docs/p0-rc.md` §6 freezes runtime and protocol files at the RC baseline, and requires a new RC tag, a rerun of all suites and an explicit note in the reproduction issue for any runtime change. This decision therefore means:

- Cut **`p0-rc5`** with a new runtime baseline. `p0-rc4` and earlier tags stay untouched as history.
- Rerun everything: mock 44/44, live node 12/12, hardening 5/5, live browser E2E, unified report, source and licence checks, and `perf:p0 --strict` on headed loopback. `p0-rc4` results do not carry over.
- Update the baseline references in `docs/p0-rc.md`, `docs/04`, the runbook and [issue #1](https://github.com/haeliotang/choroweave/issues/1), whose body still names `p0-rc3`.
- An external reproduction run on `p0-rc4` would have to be repeated. Issue #1 had no comments on 2026-12-24, so changing now is cheaper than changing after someone reports.

**Recommended timing:** decide and cut `p0-rc5` before soliciting the external reproduction. If the maintainers will not cut a new RC before G0, the spec text can still be accepted and the viewer's behaviour listed as a known deviation, but v0.1 should not be declared final while its reference viewer contradicts it.

### Migration note

- Manifests written to the spec, including the signed example, need no change.
- Manifests written to match the P0 viewer must move the door pose to the `entity` node, put a target-world pose in `anchor`, and set the angle to the facing they intend; `new = 180 − old`, normalised to [−180, 180], keeps what the viewer showed. Signed manifests must then be re-signed. The only such manifests known are the two P0 fixtures, which are unsigned.
- `schemaVersion`, `protocol.version` and `CHW_portal.version` stay `0.1`: no field is added or removed, and v0.1 is not final.

## Evidence

| Claim | Grade |
|---|---|
| Field meanings, fixture values, missing `neon_door` nodes: read from the repository at `f58d0a5`; `apps`, `packages`, `scripts`, `worlds` and `schemas` are identical to baseline `854f114` | A |
| Facing and distances: computed with Babylon.js 9.35.0 (null engine) from the viewer's expressions at `854f114` | A |
| After the change, both P0 worlds spawn facing their door, with no prompt at spawn and one at the door: browser E2E at `f8d19a0`. The new assertions fail when the old facing, `anchor` as door pose, or a missing node is reintroduced | A |
| 22/22 for the signed example, both P0 worlds and variants with A2/B2 values, an extra field, or a nonsense anchor: run with `packages/check` | A |
| Editing `anchor` or `rotationY` in the signed example breaks its signature: run with `packages/check` | A |
| glTF 2.0 is right-handed, +Y up, asset front +Z ([specification](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html) §3.4) | A |
| `OMI_spawn_point` defines no forward axis ([README](https://github.com/omigroup/gltf-extensions/blob/main/extensions/2.0/OMI_spawn_point/README.md)) | A |
| No other manifests depend on the viewer's reading: none known, but absence cannot be proven | C |

## Open questions

1. **Does `anchor` ever take effect?** *Resolved by [ADR-16](ADR-0016-landing-precedence.md) on 2026-12-24; original question follows.* §6.4 rule 4 ranks the target's `spawn` above `anchor`, and `spawn` is a required field, so read literally `anchor` is never used. Rule 3 says the target MAY ignore it, which implies it normally counts. This needs its own clarification before final freeze. This decision works either way: the viewer already lands at the target's `spawn`.
2. **Should the conformance suite grow?** Cases for a resolvable `entity` node and for facing would let external implementers catch both errors. They would need scene access and change the published 22 and 44 counts, so this ADR adds E2E assertions first and leaves numbered cases to the reviewers.

## Review signals

- An external implementer reports a manifest that relies on the viewer's reading: reconsider the migration path before freezing.
- A client needs door positions without loading the scene: reopen A3 as an optional field in a later minor version.
- `OMI_spawn_point` or a Khronos extension defines a different forward axis: revisit B2 before submitting `CHW_portal` for standardisation.
