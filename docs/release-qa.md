# Release QA for v1.1.0

Proposed upgrade from v1.0.0, pending David’s review. No production testing was performed.

## Verified

- All 48 tests passed. Lint, build and database integration checks also passed.
- The Chrome matrix passed at desktop and mobile widths. It covered all three Past Events filters and Active Events for the organizer, a participant and an unrelated user.
- Live Discord checks verified event panels and calendar creation, rescheduling and retry. Cancellation was simulated only.
- The live manual draw left the event announcement marked CLOSED in the event channel. The separate loot channel received both the updated DRAWN panel and the results report. The sole bidder won four boxes of Quantanium. Two items showed no eligible bids. The draw disabled automatic drawing and cleared its deadline.
- The PostgreSQL 16 rehearsal upgraded a v1.0.0 schema with synthetic data. Existing event and template slots survived. The assignment test rejected schedule conflicts and allowed exactly one claimant for the last slot.
- Phase 3 closed as working as intended. Routing remains unchanged.

## Pending acceptance

- [ ] Before enabling calendar publishing for a production server, use a disposable staging listing to verify manual linking, cancellation and permission failures. Leave existing inspection examples intact. Confirm that another server with the setting off stays unaffected.
- [ ] Check the actual Discord mobile client. The narrow Chrome test covers the web app only.
- [ ] Repeat tests on the final versioned release candidate. Confirm a clean image build, database and settings restore, schema comparison and rollback rehearsal. Record the candidate commit and image digest.
- [ ] Review the evidence and record David’s release decision for v1.1.0.
