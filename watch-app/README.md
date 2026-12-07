# opengym for BlueOS

BlueOS watch companion for openGym. Display name: `opengym`; package identity:
`com.zcode.gymtimer`. The circular launcher icon is in `src/assets/images/logo.png`.

## Current review build: Watch 0.6.32 (square only)

The 390×450 review build ports the official openGym v1.4.5 square Wear OS
components into the actual BlueOS pages, in Chinese. It changes navigation to
Overview / Set / Metrics / Media, replaces the old circular controls, and reduces
persistent downlink chunk reads from quadratic to linear work. The phone also sends
muscle metadata and a valid birth year for real metric views.

This is **not a completed 100% reproduction**. Timed holds/count-in, weigh-in,
fix/side/superset states, Pulse sparkline, system media control and native pixel
comparison remain outside the verified implementation. The browser scenes are
source-derived previews, not device or upstream screenshots. The default build
script packages `watch-square` only; the previous round release is historical.

See the [Chinese source mapping, transport evidence and acceptance checklist](../docs/dev/WATCH_OFFICIAL_WEAR_0_6_32.zh-CN.md).
The following older release notes describe historical behavior; set dots and the
two-page operations navigation no longer describe this review build.

## Training

Watch 0.6.30 / phone 1.6.27 retain vector-only complete/undo controls and capsule
navigation, with the actual remaining-set count beside the exercise title.
Tap a title to expand its full name in the native exercise list; rest shows the
next exercise and set number on separate lines. Current-set, rest and both editor
modes stay on one screen. Last-time summaries remain read-only.
Countdown, HR, calories and sync status use separate update budgets with unchanged
values left alone. Every valid HR sample is accumulated; disk writes are batched
at ten seconds or a ten-bpm change, with pause/close boundaries preserving samples.
Square packages use a 390px design width; round packages use 466px, and device
media styles are resolved by the native compiler. See
[release scope](../docs/dev/RELEASE_1_6_27.zh-CN.md) and
[large UI scope and verification](../docs/dev/WATCH_LARGE_UI_20261112.zh-CN.md).

The earlier Watch 0.6.17 / phone 1.6.11 rebuild established the GT1 390x450 viewport
and the V3/V4 hierarchy for prescription, countdown and summary. Set dots have no numeric labels:
white outline=current, white fill=completed, dark fill=unfinished. Exercise navigation
uses title-tap, with a separate disclosure button to expand each exercise's sets.
Every route fills the viewport. Current-set and rest contents have fixed height
budgets; secondary lists absorb overflow and leave fixed actions reachable. See
[historical GT1 rebuild and acceptance](../docs/dev/WATCH_GT1_UI_REBUILD.zh-CN.md).

- Swipe left to switch between training and operations; swipe right to open the exercise list.
  Vertical gestures scroll secondary pages only. Tap the exercise name to open its expanded details;
  selecting an exercise in the list jumps to its first unfinished set.
- Tap a set dot to select it, including a completed set for undo.
  The source update shows up to five dots at once; larger plans use three-dot
  windows plus two navigation targets, each 48px. Selection keeps stable session and row IDs.
  As of 0.6.26, repeat nodes retain stable keys, current-set taps do not write, and
  rapid taps coalesce for 120ms before committing only the latest unaccepted target.
  Accepted durable events remain intact; leaving the page cancels uncommitted input.
- Tap weight/reps once to select the field. Rotate the crown to adjust the selected field only;
  tap the selected field again for the keypad. Rest retains its own 5-second crown adjustment.
  The keypad shares one draft between digit entry, +/- and crown; cancel does not save.
  Both quick adjustment and the complete twelve-key keyboard fit one screen,
  with fixed Save/Cancel buttons and no vertical scrolling.
- Last time appears before completion, when matching history exists. Tap the small
  summary to open read-only history details. Current training and rest never scroll;
  training statistics remain on the operations page.
- Heart rate stays on the training screen, including rest. Calories are estimates. Healthy sync
  diagnostics do not occupy the main training area; connection failures remain visible.
- Phone-started workouts open the training page directly, including an active session restored
  at launch. A newly committed watch start opens the phone workout route once while the phone
  app is running. This is not an Android background/lock-screen Activity launch guarantee.
- Training shows completed/remaining sets; tap completion again to undo. Operations shows the
  clock, elapsed time, completed volume, calories and heart rate, with add/remove set and
  pause/resume controls. Save/end uses the same confirmation flow from every entry point;
  completion alone never silently saves. Conflicting-session and abandon confirmation remain.
- Plans sent from the phone are cached for offline starts. AI plan changes affect routine
  templates only: they must not truncate an active workout or rewrite logged history. The
  phone must confirm conflicts before an offline watch save changes an already closed record.
- Unsaved watch sessions expire after six hours from the current training segment's start.
  Previously saved history is retained. The close event is queued for reconnection.
- Watch exercise demonstrations were removed in 0.6.17: no frame requests, native
  extraction plugin, player or demo file capability. Phone exercise videos remain.
  Old demo cache files are not actively deleted; training storage is untouched.

## Transport and Persistence

Watch 0.6.28 / phone 1.6.25 fix a set-dot queue that never ran on the BlueOS
timer bridge: native timer callbacks now use an ordinary Function wrapper.
Unsaved crown rest previews survive unchanged echoes only; a phone rest skip or
changed round cancels the obsolete preview. Page adoption and callback failures
have bounded diagnostic records separate from durable transfer receipts. See
[evidence and verification scope](../docs/dev/RELEASE_1_6_25.zh-CN.md).

Watch 0.6.27 / phone 1.6.24 preserve interaction evidence against reconnect traffic
within the existing 64-event / 24KB diagnostic journal, report eviction counts, and
record why set-dot actions are blocked. This improves diagnosis; the reported native
second-set touch failure still needs device evidence. See
[release scope and capture steps](../docs/dev/RELEASE_1_6_24.zh-CN.md).

Watch 0.6.25 / phone 1.6.22 negotiate inline canonical command corrections. Ordinary
commands can converge through one durable committed reply plus a small applied ACK;
startup, structural changes and baseline gaps retain reliable snapshot transfer.
See [command flow and measurements](../docs/dev/WATCH_COMMAND_SYNC_1_6_22.zh-CN.md).

Watch 0.6.13 pairs with phone 1.6.5 for durable inbox/commit receipts, negotiated
revision deltas, bounded checksummed snapshot chunks, explicit field conflicts and
adaptive retry. Old peers keep the v2 path. See [SYNC_PROTOCOL.md](SYNC_PROTOCOL.md).
The connection recovery and rest-screen fixes from 0.6.12 are included.

Watch 0.6.12 restores uplink after an SDK error or missed `onOpen`: valid incoming
messages and periodic readiness checks resume the durable outbox. Delayed probes are
scoped to the connection generation. The rest screen reserves space for the effort
entry, skip button and two-line exercise names on square and round targets.

The active transport is vivo DeviceRpc via vivo Health and BlueOS interconnect, implemented
in `src/lib/rpc.js`. The old BLE/Worker design is historical and is not the active protocol.
For a phone-led workout, the phone owns the training record. Locking the screen or switching
apps can leave the RPC connection active. After a disconnect, establish a new application
handshake before making further shared edits. Offline watch edits remain local. The older
watch-led protocol has its own durable outbox.

On the square watch, tap weight or reps to select it for the crown, tap again to deselect,
or double-tap the same value to open its keypad. Editing a working set also updates that
field on subsequent unfinished working sets in the same exercise.

## Build

Use BlueOS Studio's **blueos-pack** compiler, not the generic hap-toolkit. The latter produces
a different package format. With Studio installed:

```powershell
$env:BLUEOS_PACK = 'path/to/blueos-debugger/node_modules/blueos-pack/bin/index.js'
./scripts/build-release.ps1
```

The release script builds the current `watch-square` target, checks the compiled layout,
and writes its RPK and checksum into `releases/`. The release matrix identifies the legacy
round package separately. Install the square RPK through BlueOS Studio. Use a paired phone
and watch to verify gestures, crown input, and background RPC with the phone locked.
