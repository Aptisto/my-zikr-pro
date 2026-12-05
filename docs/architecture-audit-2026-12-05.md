# Architecture audit — 2026-12-05

Scope: read-only static inspection of the production `main` application entry point. No application code, Service Worker, database schema, or user data was changed.

## Observations

- `index.html` is approximately 721,476 characters and contains five inline JavaScript blocks plus one asynchronously loaded Supabase SDK script.
- The two largest inline blocks are approximately 188 KB and 104 KB. This makes code ownership, isolated testing, and regression localization harder.
- Static scan found 163 function declarations, 32 inline HTML event-handler attributes, 36 `localStorage.getItem` calls, 41 `localStorage.setItem` calls, and 15 `fetch` calls.
- No direct `eval()` or `new Function()` use was found in the scanned HTML.
- The repeated `render` function declarations are in separate scopes (main application, Qibla closure, and cabinet closure); they are not by themselves proof of a collision.
- Supabase JS is loaded asynchronously from jsDelivr. The application has an explicit readiness event and local-first startup fallback, which reduces the risk of the SDK CDN blocking initial rendering.
- External runtime dependencies/services include Supabase, Aladhan prayer-time API, jsDelivr, and remote font hosting. Offline behavior and VPN/network dependency need real-browser verification per feature; static inspection cannot establish availability from every network.

## Risk assessment

1. **High maintainability risk — monolithic entry point.** A large inline application makes changes difficult to isolate and increases the blast radius of regressions.
2. **Medium testability risk — inline handlers and global functions.** Many UI actions are coupled to global names and HTML markup, making unit tests and refactoring harder.
3. **Medium resilience risk — external dependencies.** Initial rendering has a fallback for a delayed Supabase SDK, but individual network-backed features still need timeout, retry, and offline-state tests.
4. **Medium data-integrity risk — many direct localStorage access points.** Storage operations are spread through the application. A future refactor should centralize them behind a validated adapter, but must preserve current keys, migration order, backup rotation, and existing user data.
5. **No confirmed critical runtime defect from this static scan.** Counts and source size are indicators for targeted testing, not proof of a failure.

## Recommended sequence

- Keep current production behavior unchanged while tests are expanded.
- Add browser coverage for the actual startup, counter persistence, backup recovery, and two isolated profiles.
- Add feature-level network failure tests for prayer times, cloud sync, and public content.
- Plan an incremental modularization by feature behind regression tests. Do not perform a wholesale rewrite.
- Before changing storage access, map every key, writer, reader, migration, and backup dependency; then test compatibility against existing snapshots.

## Limitations

This was static source inspection of the production entry point. It did not execute the application, contact Supabase, inspect private user records, or prove browser/device compatibility. No production changes were made.
