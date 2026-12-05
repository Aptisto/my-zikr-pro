# Security audit — Stage 2 (read-only production review)

Date: 2026-12-05
Supabase project: my-zikr-pro (`npuzokbkpkabsccxazkq`)
Scope: live database metadata/function definitions and deployed Edge Function source.
No production SQL, settings, Edge Functions, or application deployment were changed.

## Executive summary

The main confirmed risks are integrity/availability abuse through public RPCs and unauthenticated Push subscription mutation. The inspected admin SECURITY DEFINER functions generally perform server-side identity and role checks; their presence in the advisor list is not by itself proof of privilege escalation.

## Findings

### S2-01 — Push subscriptions can be changed without proving installation ownership
Severity: High (availability / subscription integrity)

Deployed Edge Function `push` has `verify_jwt=false`. Its `register` and `unregister` actions do not require a user JWT or a per-installation secret/proof:
- `unregister` accepts an `installationId` and deactivates every subscription row with that ID.
- `register` accepts an `installationId` and an arbitrary valid Push subscription, then upserts on `installation_id`.

The installation UUID is an identifier, not an authorization credential. Anyone who obtains/guesses an ID can potentially disable notifications for that installation; an attacker can also attempt to replace the subscription endpoint. This is a confirmed authorization-design weakness in the deployed source. It does not expose the service-role key.

Recommended remediation:
1. Introduce a per-installation random secret generated on-device and retained locally; store only a server-verifiable hash, or use authenticated user ownership for registered accounts.
2. Require proof of possession for register, update, and unregister; reject requests with no proof.
3. Rotate/re-enroll existing installations safely, with a staged compatibility period and clear user-facing recovery.
4. Rate-limit registration changes and log security-relevant events.
5. Keep the public-key endpoint public and the cron dispatch gated by its secret.

No change has been deployed. Because this affects the live push contract and existing subscribers, remediation needs a planned migration and explicit approval.

### S2-02 — Public community activity RPCs allow fabricated aggregate activity
Severity: High (data integrity)

The following SECURITY DEFINER RPCs are executable by `anon` and `authenticated`:
- `record_community_activity(installation_id,event_type,amount)`
- `sync_community_activity_history(installation_id,zikr_repeats,azkar_repeats)`
- `sync_community_activity_snapshot(installation_id,activity_date,zikr_repeats,azkar_repeats)`

The functions validate input ranges, but do not authenticate ownership of `installation_id`. The snapshot/history routines accept caller-selected installation IDs and values up to 100,000,000; activity writes accept amounts up to 1,000 per call. Public aggregate statistics can therefore be inflated or otherwise falsified. This is an integrity/anti-abuse issue, not direct access to private personal zikr records.

Recommended remediation:
- Bind writes to an authenticated user or a server-verifiable per-installation credential.
- Add server-side quotas and anomaly detection; do not treat a client-supplied UUID as proof of ownership.
- Preserve read-only aggregate public statistics where desired.

No production changes were made.

### S2-03 — Public ad event logging can be abused
Severity: Medium (analytics integrity)

`log_ad_campaign_event` is executable by anon. It checks that a campaign is active and validates event type, but the caller supplies `visitor_id`. The uniqueness constraint limits duplicate campaign/visitor/day/type records, but an attacker can generate many visitor UUIDs and inflate impressions/clicks/CTR.

Recommended remediation: issue a signed/short-lived visitor token or record events through a rate-limited Edge Function with bot controls. Treat CTR as approximate until addressed.

### S2-04 — SECURITY DEFINER advisor warnings require interpretation
Severity: Informational / review completed partially

Live advisor reports 9 SECURITY DEFINER functions callable by anon and 28 callable by authenticated. The public read functions (`get_active_ad_campaigns`, aggregate community statistics, `get_public_activity_stats`, `get_public_app_settings`) return intended public data. The three community write RPCs and ad-event logger are the public integrity concerns described above.

The inspected admin SECURITY DEFINER routines check `auth.uid()`, reject anonymous/unconfirmed accounts, and query active `admin_members` roles. Their ACLs grant authenticated execution but do not replace these internal checks. One legacy overload of `admin_get_audit_log(p_limit integer)` is executable only by postgres, not anon/authenticated. Continue checking every admin routine's role allow-list and argument validation before changing grants.

### S2-05 — RLS enabled, no policy
Severity: Informational (default-deny behavior)

The advisor reports 11 tables with RLS enabled and no policies, including event/audit/runtime settings tables. This normally blocks direct PostgREST access for anon/authenticated roles. SECURITY DEFINER functions and service-role Edge Functions can still access these tables, so review their access paths individually. Do not add broad policies merely to clear the advisor.

### S2-06 — Leaked password protection disabled
Severity: Medium (account hygiene)

Supabase Auth reports leaked-password protection disabled. Enable it after reviewing the Auth configuration and user impact. This is a dashboard/auth setting and was not changed.

## Edge Function review notes

- `push`: `verify_jwt=false`; broadcast/audience actions independently validate a non-anonymous user and active admin role. Dispatch checks `x-cron-secret`. The public-key endpoint is read-only. Register/unregister are the weak ownership boundary (S2-01).
- `support-submit`: `verify_jwt=false` by design for public support submission. It bounds request size, validates category/message, validates attachment MIME and file signature, caps attachment size at 3 MB, and enforces a per-IP-hash hourly limit of 5. Residual concerns: IP-based rate limiting can be bypassed via distributed IPs; failed ticket inserts remove uploaded attachments; CORS is wildcard. No immediate unauthenticated database read/write endpoint was found beyond the intended ticket intake.

## Next actions (not yet executed)

1. Design a backwards-compatible per-installation ownership proof for Push; plan re-enrollment.
2. Secure public community activity writes without breaking aggregate reads.
3. Protect ad event analytics against forged visitor IDs.
4. Review all admin SECURITY DEFINER function bodies, especially role-specific allow-lists and owner/member-management operations.
5. Enable leaked-password protection after checking Auth settings and impact.
6. Re-run Supabase security issues after approved remediation.

## Change control

This is an audit report only. No Supabase migration was applied, no Edge Function was deployed, no Auth setting was changed, and the GitHub Pages app was not published. The protected update/delivery system (`sw.js` and release mechanism) was not modified.


## Additional administrative RPC review

A deeper read of high-impact administrative routines confirmed server-side checks for:
- confirmed, non-anonymous account identity;
- active membership in `admin_members`;
- role-specific allow-lists on member management, campaign management, content editing, settings, and support tickets;
- protection of the primary owner and restrictions on co-owner assignment/revocation.

Examples: `admin_set_member_role` permits owner/co-owner actors but only the primary owner can assign the co-owner role; `admin_revoke_member` protects the owner and restricts co-owner revocation to the primary owner. Content and runtime settings are limited to the intended editing/owner roles. This supports treating the advisor warnings on these reviewed routines as grant-surface warnings rather than confirmed unauthenticated access. This review is not a formal proof of every branch or every admin function.

The older `admin_get_audit_log(p_limit integer)` overload has no execute grant to anon/authenticated (postgres only); the newer three-argument overload has an internal owner/co-owner check.

Residual review needed: inspect the remaining admin RPCs and confirm role design matches the product's intended permission matrix. No grants were modified.
