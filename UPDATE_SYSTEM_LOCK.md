# 🔒 AZKAR — Protected Update System
**Status: LOCKED. Do not modify without explicit approval from the project owner.**

This restriction applies to the update/delivery implementation in `sw.js` and the matching update UI/registration code in `index.html`.

## Forbidden changes without explicit approval
- Service Worker registration, update polling, lifecycle and cache strategy.
- Cache names, cached core assets, version comparison and release metadata validation.
- Waiting-worker discovery and validation. Never substitute the active worker for the waiting candidate when deciding whether an update is available.
- Message protocol: `MZP_GET_VERSION`, `MZP_SKIP_WAITING`, `MZP_APPROVE_UPDATE`, message ports, payloads and acknowledgements.
- Persistent approval storage and the explicit user-consent step. Never bypass the user's **Update** confirmation.
- Activation, controller-change, reload and installed-version tracking.
- Legacy-client migration bridge, fallback update prompt, old-cache cleanup and compatibility behavior.
- DOM IDs, event listeners or modal structure consumed by the update code.

## Regression cases permanently recorded
1. The update checker queried the active Service Worker instead of the waiting candidate.
2. The approval message did not reliably activate the waiting Service Worker.
3. Older cached app shells could lack a working update prompt.
4. A malformed legacy-bridge cleanup expression could break the compatibility path.

## Required practice for future work
- Treat marked code regions in `sw.js` and `index.html` as protected.
- Do not refactor, reformat, rename, move or “simplify” protected code during unrelated UI/content tasks.
- Do not change the protected system unless the project owner explicitly asks to change the update mechanism itself.
- If a requested feature appears to require touching protected code, stop and explain the dependency before making changes.
- Any owner-approved update-system change requires a focused review of old installed clients, waiting-worker detection, user consent, activation, cache migration and actual deployed delivery.

**Important:** This file is a project-level guardrail for maintainers and future coding agents. It does not technically prevent a repository administrator from editing the files; the code comments and this policy must be followed.
