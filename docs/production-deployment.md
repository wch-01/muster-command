# Muster Command production deployment

**Draft for David’s review · proposed v1.0.0 → v1.1.0**
Confirm the live version before proceeding. Phase 3 is closed as working as intended. This release requires no loot routing changes.

## 1. Prepare and verify

- Review the [release notes](release-notes.md), [QA record](release-qa.md) and complete release diff. Verify the intended files and version in the package manifest, lockfile, README and web footer. Record the approved full commit SHA independently of GitHub. Only after review and publication approval, push that exact commit to the agreed GitHub repository and release ref. Confirm the remote ref resolves to the recorded commit. Any changed commit requires fresh review. This guide authorizes neither publication nor deployment.
- Rehearse section 2 against that commit before the production window. Obtain separate deployment approval before any work on the live host.
- Choose a quiet window outside active operations and loot deadlines. Record due raffles and reconcile results after restart. The scheduler checks immediately when the bot connects, even while the web front end is in maintenance mode. Check for ungrouped legacy ship or ground slots on the clone because startup can backfill groups for events and templates.

- Record the approved commit, maintenance window, operator, rollback owner and stop criteria. Confirm tests and staging checks. Record the running bot container's exact image ID and retain a protected local rollback tag pointing to it. Verify the tag against that ID before rollback. Suspend image pruning until recovery is confirmed.
- Confirm the existing Compose project name, file order, bot and PostgreSQL containers, database identity, mounted volume names, free space and current service health. Preserve the existing configuration and secret references securely. Stop if the topology differs from this guide. A different project name can silently create empty volumes.
- **Block automatic schema changes.** The repository Compose command runs Prisma with `--accept-data-loss` on every bot start. The package database push script does too. Use neither. Require a persistent production override loaded last for deployment, restarts, automation and rollback. For example, with `BOT_IMAGE` set to the approved immutable image reference, use this override on the deployment host.

  ```yaml
  services:
    bot:
      image: ${BOT_IMAGE:?Set the approved image reference}
      command: ["node", "dist/index.js"]
  ```

In the examples, `dc` means the operator’s existing `docker compose` invocation with the verified project, configuration files and final override. Keep the Compose project directory fixed so relative mounts and configuration paths remain stable. Never log the full configuration.

### Build locally on the deployment host

Before freezing writes, use a private POSIX shell on the live host. Set `GITHUB_URL` to the independently verified GitHub remote without embedded credentials, `RELEASE_REF` to the agreed full remote ref, `APPROVED_SHA` to the full SHA from the approval record and `CHECKOUT` to a new absolute path outside the running installation. Use read-only repository access. Keep settings, SQL, dumps and credentials outside the build context.

```sh
set -eu
test ! -e "${CHECKOUT:?}"
git clone --no-checkout --no-tags "${GITHUB_URL:?}" "$CHECKOUT"
(
  cd "$CHECKOUT"
  git fetch --no-tags origin "${RELEASE_REF:?}"
  test "$(git rev-parse --verify 'FETCH_HEAD^{commit}')" = "${APPROVED_SHA:?}"
  git checkout --detach "$APPROVED_SHA"
  test "$(git rev-parse HEAD)" = "$APPROVED_SHA"
  state=$(git status --porcelain --ignored --untracked-files=all)
  test -z "$state"
  docker build --label "org.opencontainers.image.revision=$APPROVED_SHA" \
    --tag "muster-command:$APPROVED_SHA" .
)
export BOT_IMAGE="muster-command:$APPROVED_SHA"
CANDIDATE_ID=$(docker image inspect --format '{{.Id}}' "$BOT_IMAGE")
dc config --quiet
```

Stop on any mismatch or failure. The Dockerfile installs locked dependencies, generates Prisma Client and builds Angular and the server. Record the local image ID alongside the approved SHA. Privately verify the resolved bot image, direct Node command and mounts. Keep both images available locally. Never deploy from a moving branch tip or an uploaded workstation build.

## 2. Rehearse on an isolated restore

The v1.0.0 tag comparison adds nine columns and one unique index. Event gains `publishScheduledEvent` (false), `durationMinutes` (120), nullable `scheduledEventId` (unique), `scheduledEventLocation` and `scheduledEventError`. CrewSlot and EventTemplateSlot each gain nullable `shipDescription` and `buttonLabel`. Confirm this against the actual restored database.

1. Use a protected recent dump or take one as below. Restore into a fresh, isolated PostgreSQL 16 database with `pg_restore --exit-on-error --single-transaction`. Verify table counts, representative events, assignments and raffles. Keep the clone disconnected from live Discord credentials and other integrations.
2. From a separate rehearsal checkout of the approved SHA with locked Prisma 5 dependencies, point `DATABASE_URL` exclusively at the restored clone. Verify the target independently. Set `SQL_FILE` to a new protected absolute path outside the checkout. Generate SQL in a restricted POSIX shell.

   ```sh
   ./node_modules/.bin/prisma migrate diff --from-schema-datasource prisma/schema.prisma \
     --to-schema-datamodel prisma/schema.prisma --script > "${SQL_FILE:?}"
   ```

3. Compare every statement with the approved release changes and migration history. Check Event calendar defaults (publishing off, duration 120 minutes), nullable link/location/error fields and uniqueness of non-null Discord IDs. Investigate existing duplicates, lock duration, backfills and any drift. Stop for unexpected changes, drops, destructive conversions or unreviewed constraints. Never assume migration history matches the live schema.
4. Rehearse only reviewed, transaction-compatible SQL with the apply command below against the isolated stack. Repeat the diff with `--exit-code` and require exit 0. Verify data counts, candidate behavior and old-image compatibility with the upgraded schema. Record the approved SQL checksum and tested recovery time.

## 3. Freeze writes and back up

Place the site in maintenance mode, suspend other writers and automatic restarts, then run `dc stop bot`. Keep PostgreSQL running. Confirm the bot is stopped. In a private POSIX shell, set `BACKUP` to a new absolute directory outside the checkout. These commands assume the verified Compose database and role.

```sh
set -eu
umask 077
mkdir -m 700 "${BACKUP:?}"
dc exec -T postgres pg_dump -U bot -d starbot -Fc > "$BACKUP/starbot.dump"
dc exec -T postgres pg_restore --list < "$BACKUP/starbot.dump" > "$BACKUP/contents.txt"
docker cp "$(dc ps -aq bot):/app/data" "$BACKUP/data"
```

Verify the settings snapshot against the mounted directory, preserve ownership information, checksum the artifacts and store an encrypted off-host copy. Restore the final dump into a fresh isolated database and verify counts against the frozen source. Regenerate the diff there and require the approved SQL checksum. Stop on any mismatch or failed restore.

## 4. Apply and roll out

Confirm the production target again. Skip SQL for an empty diff. Otherwise set `SQL_FILE` on the host to the protected reviewed file, verify its checksum against the approval record and apply it once with bounded locks and errors set to abort the transaction.

```sh
dc exec -T postgres psql -X -U bot -d starbot -v ON_ERROR_STOP=1 --single-transaction \
  -c "SET LOCAL lock_timeout = '5s'" -f - < "${SQL_FILE:?}"
```

Stop on SQL errors. Verify schema and counts before starting the bot. Persist the selected `BOT_IMAGE` in the host's existing deployment configuration for future restarts. Set `EXPECTED_ID` to the recorded candidate image ID for rollout or the saved previous image ID for rollback.

```sh
test "$(docker image inspect --format '{{.Id}}' "${BOT_IMAGE:?}")" = "${EXPECTED_ID:?}"
dc config --quiet
dc up -d --no-deps --no-build --pull never bot
test "$(docker inspect --format '{{.Image}}' "$(dc ps -q bot)")" = "$EXPECTED_ID"
dc ps
dc logs --since 5m --tail 100 bot
```

Confirm one bot instance, expected image and direct Node command. Check logs privately for restart loops, Prisma errors and Discord readiness. Check the configured site root on port 3000 through the approved access path, sign-in, guild isolation, active events, history scopes and existing calendar links. Keep publishing settings unchanged. Use read-only checks for loot and routing.

Reopen traffic only after checks pass. Monitor errors, database locks, latency, calendar failures and duplicate publications for at least 30 minutes and through the next scheduled event. Record findings and the deployed image reference.

## 5. Roll back

On failed startup, data discrepancies, access regressions or duplicate publications, freeze writes and stop the bot immediately. Preserve logs, current data and settings. Verify the transaction outcome before retrying anything.

- If the previous image passed compatibility checks, retain additive schema changes. Set and persist `BOT_IMAGE` to the saved rollback tag and set `EXPECTED_ID` to the recorded previous image ID. Verify the safe override again, recreate only the bot using the section 4 startup block and repeat smoke checks. Restore settings only if necessary after reconciling changes.
- If compatibility or data integrity is uncertain, keep maintenance mode active. Restore the verified backup into a separate database, reconcile any later writes and Discord-side changes, and obtain approval before switching over. Retain the original volumes and database for recovery. Never overwrite live data, remove volumes or run an automatic reverse migration.
