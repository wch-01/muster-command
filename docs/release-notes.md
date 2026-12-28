# Latest release: [Muster Command v1.1.1](hotfix-1.1.1-release-notes.md)

# Muster Command v1.1.0

Draft for review · Changes since v1.0.0

## License change

Muster Command v1.1.0 is source-available under [PolyForm Noncommercial 1.0.0](https://polyformproject.org/licenses/noncommercial/1.0.0/). Review the [LICENSE](../LICENSE) file before upgrading. Earlier copies released under AGPL-3.0-only remain under that license.

## Organizing events

Fleet instructions now appear once above the ships. Add optional ship descriptions and custom signup button labels for ship or ground roles. Preview the Discord announcement and buttons before creating the event. Templates retain descriptions and labels.

## Signing up

Long button labels shorten the ship or team name first to keep the role readable. Events with up to 23 roles use direct signup buttons. For larger events, select **Choose a role** to browse every role privately, 20 per page, even when Discord shows a shortened roster.

## Past Events

- **My Events** opens by default and shows events you organized or joined.
- **Organized by Me** shows only events you created.
- **All Server Events** shows every closed event on the selected server.

## Optional Discord calendar

Calendar publishing is off by default. Once a server admin enables it, organizers can opt in per event. Set a future start time, an external location and a duration (default 120 minutes). Create a listing or link an existing external Discord event by ID. Calendar settings stay out of templates.

Owners can edit open events and retry failed syncs. Updates flow from Muster Command to Discord. Marking yourself interested on Discord does not reserve a role.

**Linking gives Muster Command control of the listing.** Ending the event or turning off publishing for that event cancels a scheduled listing or completes an active one. Disabling the server integration stops all syncs, including closure.

## Upgrading from v1.0.0

The source build now uses Angular’s application builder directly. Install the updated lockfile with `npm ci`. Use a current Node.js 22 or 24 maintenance release as listed in the README. This release also updates the Discord networking dependencies and moves settings validation to Zod 4.

- Back up PostgreSQL and test the updated Prisma schema on a copy. Apply the new slot and calendar fields and unique Discord event ID index. Regenerate the Prisma client and rebuild the server and web app.
- For calendar publishing, grant the organizer and bot **Create Events** or **Manage Events**. Linking existing listings requires **Manage Events**. Run one publishing process.
- Loot routing works as intended and is unchanged. Existing channel settings still apply.
