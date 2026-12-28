# Muster Command v1.1.1

Hotfix for v1.1.0. The license and existing calendar behavior are unchanged.

## Changes

- Event owners can edit the 24/48-hour loot window before closing an event. Closed events with an open, future-dated automatic draw can be extended by 1, 6, 12 or 24 hours, up to seven days from the original end. Repeated closing or stale extensions cannot reset deadlines or duplicate awards.
- The event detail and Past Events pages display a live loot countdown. At zero, the scheduled draw is due; existing bidding behavior remains unchanged until the pool actually draws.
- Admin settings show a floating Save button when edited, retain changes on errors, and warn about unsaved edits.
- Optional per-server pre-draw reminders, disabled by default, configurable 1, 2 or 6 hours before a scheduled automatic draw. Reminders use the configured loot destination and persistent duplicate prevention.
- Optional event deletion, disabled by default, for eligible completed events. Owners and server administrators can delete; only System Admin can recover the deleted records for 30 days from deletion. Expired deleted events and their related records are permanently removed from the application database by a periodic cleanup. Normal completed events, active loot and linked or uncertain calendar events are protected. Posted Discord messages and backup retention are unaffected. Turning off deletion does not cancel already requested deletion.

## Upgrade from v1.1.0

Back up the database, verify its current schema and rehearse the additive SQL in [hotfix-1.1.1-migration.sql](hotfix-1.1.1-migration.sql) on a copy. The delta adds five nullable/defaulted Event archive/audit fields and a reminder claim table. Generate Prisma client and rebuild the application. Do not blindly apply the legacy migration history or run `db push --accept-data-loss` against a live database. Existing events default to undeleted; optional reminder/deletion settings default off.

Verification: 56 unit tests, server and Angular builds, isolated PostgreSQL/API tests for extension, reminders, deletion, recovery and retention, plus browser countdown and Admin save tests passed. Live Discord acceptance testing of optional notices remains recommended before enabling them.