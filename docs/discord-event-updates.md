# Discord event updates after 1.0.0

## Organizer guide

**Phase 1.** Put rally instructions on the fleet. They appear once above the ships. Keep ship names short and put transport limits or equipment requirements in the ship description. Long automatic button labels shorten the ship or team name first.

**Phase 2.** Set an optional button label on a role and check the preview before creating the event. Give each custom button a distinct name. Templates keep the descriptions and labels. Existing messages use the new layout on their next refresh. Up to 23 roles use direct buttons. Larger events open a private chooser with 20 roles per page. A long public roster can be abbreviated while all roles remain in the chooser.

**Phase 3 is closed.** Loot routing works as intended. In channel mode, configure the loot destination before first publishing an event. The bot saves that destination with the pool and uses it for the bidding panel and results. Without a separate loot channel it uses the event channel. Thread mode keeps loot in the event thread. Changing the setting later does not move an existing pool. No routing changes are included.

**Past Events.** My Events includes events you organized or joined. Organized by Me shows your events even if you never took a role. All Server Events lists closed events on the selected server. Passing the start time alone does not close an event.

**Phase 4.** Enable calendar publishing in administration for the selected Discord server, then opt in on a web event. Supply a future start, an external location and a duration (default 120 minutes). Leave the ID blank to create a Discord event. Enter an existing external event ID only if Muster Command should control its details and lifecycle. The organizer needs Create Events or Manage Events to publish and Manage Events to link. Grant the bot the corresponding permissions.

The owner can edit the open event and save again to retry sync. Discord interest does not assign a role. Updates flow from Muster Command to Discord. Existing active events keep their Discord start. Turning publishing off on an individual event cancels a scheduled listing or completes an active listing. Ending the Muster event also ends the listing. Turning off the entire server integration stops all synchronization, including closure. Disconnect individual events first if needed.

Set a public app URL for a signup link when Discord announcement messages are disabled. Use one publishing process. Duplicate prevention serializes requests within that process and checks for an earlier bot-created listing after a lost response.

## Staging checks before rollout

1. Back up PostgreSQL. Compare the deployed schema with the updated Prisma schema. The change from 1.0.0 adds optional slot fields, calendar fields with publishing off by default, and a unique index on the nullable Discord ID. Apply to a disposable database first. Check old events and templates, then run the assignment integration test there.
2. Recreate Polaris with Captain and Gunner, three escorts, Recovery and Extra Crew. Compare the preview with desktop and mobile Discord. Verify one rally note, readable roles, disabled full slots and accurate counts after signup and withdrawal.
3. Test 23 and 24 roles. Claim a role on the second private page, verify public roster refresh, then try a conflicting assignment. Save and reload a template.
4. In a test guild, publish, reschedule and retry. Confirm a single listing and working links. Test a separate existing external listing, missing permissions, a deleted listing, opt-out and closure. Verify publishing remains off in a second guild.
