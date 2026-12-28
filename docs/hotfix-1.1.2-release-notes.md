# Muster Command v1.1.2

## Full event editing

Event organizers can now use **Edit Event** on any open event to change the same settings available when creating it. Edit fleets, ships, ground teams, roles, capacities, schedules, descriptions, labels, extra crew, logos and loot rules. Save changes to the existing event instead of recreating it.

- Change between space-only, ground-only and combined operations, including removing an entire fleet or ground team.
- If removing occupied roles, the editor lists the affected signups and requires confirmation before saving. Unaffected signups, loot items and bids remain intact. Newly changed signups trigger a conflict instead of being silently removed.
- Existing Discord announcements refresh after an edit, with generated open loot-pool titles following event renames. No duplicate announcement is required.
- Existing schedule conflict, cross-server and organizer permission protections remain in effect. Closed events still use the existing history and loot controls.

No database schema migration is required. Previous v1.1.1 features and settings are retained. The local browser and PostgreSQL integration checks, 62 host tests and six container regression tests passed.
