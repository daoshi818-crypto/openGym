# Phone health transport: capability and device checks

One APK shares the vivo Android SDK binding but has independent training and health listeners. Health messages must use health_ types and appPackage com.zcode.gymhealth. Training remains com.zcode.gymtimer. Health initialization never activates the training session. initWatchHealthReception initializes the health listener and SDK at Android startup/resume; pauseWatchHealthReception stops accepting future batches when the module is disabled, without disconnecting training.

The private-file write precedes saved ACK generation. Storage errors produce storage_failed; duplicate retries merge idempotently. The phone retains 90 days of daily snapshots and validated previous sample pairs. Export subscribers run after persistence and the ACK attempt. Health Connect errors cannot revoke the receipt.

## Confirmed SDK surface

Inventory mobile-side.md documents BUSINESS_DATA with pkgName com.vivo.health. javap of sdk-inspect/classes.jar confirms Request.Builder fields action, modelVersion, data, pkgName, code, seqId, timeout and originPkgName: no watch-package selector. The pull-up action explicitly supplies package and router, but that does not prove routing for subsequent BUSINESS_DATA. Interconnect send.success has no documented response argument.

ACK is attempted on the original Request through Util.responseData and via BUSINESS_DATA with explicit targetPackage com.zcode.gymhealth and matching batchId. The application target guards consumption; platform delivery to a specific watch package remains unconfirmed. Empty send.success or code 0 must never dequeue a batch. The watch requires an explicit matching saved receipt. No health failure falls back to a training command, launch or ACK. Notifications have no original request to respond to; they depend on guarded BUSINESS_DATA delivery.

## Required real-device checks

These are not established by compilation or mocked tests:

- Install both BlueOS packages with the same phone APK. Keep the training pairing. Verify health data arrives during active phone training and after phone process restart/foreground resume.
- Explicitly launch gymhealth; verify it opens and gymtimer is never substituted. Report SDK launch errors as returned.
- Capture actual send.success payload and onMessage for original-request response and BUSINESS_DATA ACK. Determine whether Health delivers to originating, active or both watch packages. Keep queued records for empty success.
- Deliver a health ACK to training and a training payload to health; verify neither changes unrelated data. Wrong targetPackage and wrong batchId must not dequeue.
- Disconnect between file write and ACK, kill/restart both processes and retry. Verify persisted records remain deduplicated and saved never precedes disk success.
- Exercise full/denied storage, Bluetooth/service disconnect and missing health package. Missing delivery must retain queued batches, not trigger a training fallback.
- Disable the health module; verify future health batches are neither persisted nor ACKed until reenabled. Disconnect training separately and verify the health listener remains independent.
- Deny or partially grant Health Connect permissions; force export failure. Phone receipt must still succeed and export can retry from persisted source data after resume.
