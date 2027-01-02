# Production runbook

GymTracker runs on the owner's VPS next to MealPlan, behind MealPlan's shared edge Caddy (spec §16).
Day to day nothing is done on the server: merge to `main`, and GitHub tests, builds and deploys.

```
internet -> edge Caddy (/opt/edge: ports 80/443, TLS; shared by every app on the server)
         -> gymtracker-web (our Caddy: the PWA, /media, /api proxy)  -> api -> postgres
```

The server address and the domain are never written in this repository. Below, `<server>` is the
server's address and `<domain>` is GymTracker's host name (`gymtracker.` on the owner's domain).

| File | What it is |
|---|---|
| `docker-compose.yml` | The `gymtracker` compose project in `/opt/gymtracker`: `postgres`, `api`, `web`, and the one-off `seed`. No host ports; only `web` joins the external `edge` network, as `gymtracker-web`. |
| `api.Dockerfile`, `api-entrypoint.sh` | The API image: migrations as the owner role, then uvicorn with one worker. |
| `web.Dockerfile`, `Caddyfile` | The web image: the built PWA served by Caddy, with the security headers. |
| `caddy/` | Caddy built from its official source with patched Go and libraries, until a release includes them (why and when to remove it: `web.Dockerfile`). |
| `postgres-roles.sh` | Creates the production database roles on the first start (with `backend/src/gymtracker/db/roles.sql`). |
| `edge-site/gymtracker.caddy` | Our site on the edge: `/opt/edge/sites/gymtracker.caddy`. |
| `remote-deploy.sh` | Runs on the server for each deploy. Tests: `bash deploy/tests/test_remote_deploy.sh`. |
| `smoke.sh` | Checks a running stack, and that the door for agents is open or shut as the site itself says; `--headers` also checks the security headers and caching, `--agents on` or `off` that the switch is where you want it. Tests: `bash deploy/tests/test_smoke.sh`. |
| `scan-image.sh` | Trivy on a built image (CI and the weekly scan). Reviewed exceptions: `/.trivyignore.yaml`. |
| `backup.sh`, `systemd/` | Nightly encrypted `pg_dump` on the server. |
| `pull-backups.sh`, `install-backup-pull.sh` | The Mac's daily pull of those backups. |
| `restore-check.sh` | Restore drill on the Mac. |
| `local.env.example`, `docker-compose.local.yml` | A local production-like run (throwaway values). |

## What the owner must do

Everything marked **You** below needs the owner's accounts, the Mac or a decision; nothing else
does. Steps marked **Claude — run with the owner present** are exact commands for Claude (or the
owner) to run on the server in a session the owner watches and approves step by step; Claude
never runs them alone. The go-live checklist, `docs/going-live-stage-1.md`, follows this order.
In short:

1. **You:** DNS `A` record for `<domain>` (no `AAAA`).
2. **Claude — run with the owner present:** on the server, `/opt/gymtracker` with its `.env`
   (secrets generated in place, never shown) and `age`.
3. **You:** the backup key on the Mac. **Claude — run with the owner present:** the backup
   recipient, directory and timer on the server. **You:** the provider's backups.
4. **You:** GymTracker's own deploy key; the `production` environment with secrets `DEPLOY_HOST`,
   `DEPLOY_SSH_KEY`, `DEPLOY_KNOWN_HOSTS` and `GT_DOMAIN`.
5. **You:** branch protection on `main` requiring `check`, `security`, `e2e` and `docker`.
6. **You:** merge to `main`. **Claude — run with the owner present:** watch the deploy and run
   the smoke test.
7. **You:** after the first deploy, make the two ghcr.io packages private (or decide to keep them
   public) and give the repository access to them; run the exercise seed.
8. **You:** the launchd pull on the Mac; the first restore drill.
9. **You (when ready):** Google OAuth client and SMTP provider values in `/opt/gymtracker/.env`.

## First setup (once)

The server already runs MealPlan, so Docker, the firewall (22/80/443), the `deploy` user, the
`edge` network and the edge Caddy in `/opt/edge` exist. Log in as `ubuntu` (passwordless sudo);
`ubuntu` runs docker as `sudo -u deploy docker ...`. Never touch `/opt/mealplan` or another app's
site file.

1. **You: DNS.** At the domain's DNS provider add an `A` record `gymtracker` -> `<server>` (no
   `AAAA`). Wait until `dig +short <domain>` prints the address: the edge needs it for the
   certificate.

2. **Claude — run with the owner present: app directory and `.env`.** From the repository on
   the Mac, copy the template (placeholders only), then on the server create the directory and
   install `age`:
   ```
   scp .env.example ubuntu@<server>:/tmp/gymtracker.env.example
   ssh -t ubuntu@<server>
   sudo install -d -o deploy -g deploy -m 750 /opt/gymtracker
   sudo apt-get install -y age
   ```
   Still on the server, write `.env` as `deploy` with mode 600, generating the four secrets in
   place. `printf` is a shell built-in, so no secret appears on a command line, in a log or on
   screen; type the real host name where it says `<domain>`:
   ```
   sudo -u deploy sh -c 'umask 077 && while IFS= read -r line; do
     case "$line" in
       GT_SECRET_KEY=|GT_DB_SUPERUSER_PASSWORD=|GT_DB_OWNER_PASSWORD=|GT_DB_APP_PASSWORD=)
         printf "%s%s\n" "$line" "$(openssl rand -hex 32)" ;;
       GT_PUBLIC_URL=*) printf "%s\n" "GT_PUBLIC_URL=https://<domain>" ;;
       *) printf "%s\n" "$line" ;;
     esac
   done < /tmp/gymtracker.env.example > /opt/gymtracker/.env'
   rm /tmp/gymtracker.env.example
   ```
   Check it without showing a value: the mode must be `-rw-------`, the owner `deploy`, each
   secret 64 characters long, and `GT_PUBLIC_URL` the real address:
   ```
   sudo ls -l /opt/gymtracker/.env
   sudo awk -F= '/^GT_(SECRET_KEY|DB_[A-Z]+_PASSWORD)=/ { print $1, length($2) }' /opt/gymtracker/.env
   sudo grep '^GT_PUBLIC_URL=' /opt/gymtracker/.env
   ```
   Only `deploy` can read it (ASVS 13.3.2). The database passwords are used when the database is
   first created: set them before the first deploy. Nobody needs to know them; the "Rotating a
   database password" section below changes one if it is ever needed. The Google and SMTP values
   are added later (Settings, below).

3. **Backups.** The server encrypts each dump to a public key; the private key never leaves the
   Mac.

   **You: the key pair, on the Mac** (`brew install age` first if needed):
   ```
   mkdir -p ~/.config/gymtracker && chmod 700 ~/.config/gymtracker
   age-keygen -pq=false -o ~/.config/gymtracker/backup.key    # prints the public key, age1...
   ```
   `-pq=false` makes a classic key: newer versions of `age` default to a post-quantum one
   (`age1pq1...`), which the server's `age` 1.2 cannot encrypt to. Versions before that default do
   not know the option; leave it out there.
   Keep a second copy of `backup.key` somewhere safe and offline (a password manager): without it
   the backups cannot be read. Give Claude the public key (`age1...`); it is not a secret.

   **Claude — run with the owner present: backups on the server.** With the public key in place
   of `age1...`:
   ```
   echo 'age1...the public key...' | sudo install -o deploy -g deploy -m 644 /dev/stdin /opt/gymtracker/backup-recipient.txt
   sudo install -d -o deploy -g ubuntu -m 2750 /var/backups/gymtracker   # setgid: dumps stay readable by ubuntu (the Mac pull)
   ```
   Copy `deploy/systemd/gymtracker-backup.{service,timer}` to `/tmp` on the server, then:
   ```
   sudo install -m 644 /tmp/gymtracker-backup.service /tmp/gymtracker-backup.timer /etc/systemd/system/
   sudo systemctl daemon-reload && sudo systemctl enable --now gymtracker-backup.timer
   ```
   (`backup.sh` itself arrives with every deploy.) Check: `systemctl list-timers gymtracker-backup.timer`
   shows the next run at 03:30.

   **You: the provider's backups.** Turn on the VPS provider's own backups if they are not on
   yet: the second off-server copy. Note how long the provider keeps them, for the DPIA
   (`docs/privacy/dpia.md`, retention).

4. **You: deploy key and GitHub secrets.** GymTracker has its own key; MealPlan's is never reused.
   Make the pair on the server, add the public half to `deploy`'s keys (append: `deploy` also
   holds MealPlan's key), store the private half in GitHub and delete it from the server:
   ```
   ssh ubuntu@<server> 'rm -f ~/gt_deploy_key ~/gt_deploy_key.pub; ssh-keygen -q -t ed25519 -N "" -C gymtracker-deploy -f ~/gt_deploy_key'
   ssh ubuntu@<server> 'printf "restrict %s\n" "$(cat ~/gt_deploy_key.pub)" | sudo tee -a /home/deploy/.ssh/authorized_keys >/dev/null'
   gh api -X PUT repos/tiserrr/gymtracker/environments/production >/dev/null
   ssh ubuntu@<server> 'cat ~/gt_deploy_key' | gh secret set DEPLOY_SSH_KEY --env production -R tiserrr/gymtracker
   ssh ubuntu@<server> 'echo "<server> $(cut -d" " -f1,2 /etc/ssh/ssh_host_ed25519_key.pub)"' \
     | gh secret set DEPLOY_KNOWN_HOSTS --env production -R tiserrr/gymtracker
   gh secret set DEPLOY_HOST --env production -R tiserrr/gymtracker      # paste <server> at the prompt
   gh secret set GT_DOMAIN --env production -R tiserrr/gymtracker        # paste <domain> at the prompt
   ssh ubuntu@<server> 'shred -u ~/gt_deploy_key; rm -f ~/gt_deploy_key.pub'
   ```
   `restrict` turns off pty, port and agent forwarding; scp and the deploy command still work.
   MealPlan's runbook rewrites `authorized_keys` with `tee` (no `-a`) when it rotates its key:
   after a MealPlan key rotation, append GymTracker's public key again (or rotate it too).
   Optionally, in the `production` environment's settings, allow deployments from `main` only.

5. **You: branch protection.** On `main`, require pull requests and the status checks `check`,
   `security`, `e2e` and `docker`.

6. **First deploy.** **You:** merge the pull request to `main`. `deploy` runs after check,
   security, e2e and docker pass.

   **Claude — run with the owner present: watch it and smoke-test.** From the repository on the
   Mac:
   ```
   gh run list -R tiserrr/gymtracker --branch main --limit 1
   gh run watch -R tiserrr/gymtracker <run-id> --exit-status
   bash deploy/smoke.sh --headers https://<domain>
   ssh ubuntu@<server> 'sudo -u deploy sh -c "cd /opt/gymtracker && docker compose --env-file .env --env-file image.env --env-file edge.env ps"'
   ```
   The run must end green (its own smoke step included), the local smoke test must print only
   `ok` lines, and `postgres`, `api` and `web` must be `healthy`. Then open `https://<domain>`,
   try the demo, and check the certificate in the browser. If anything fails, stop: see
   Rollback. One known exception: the very first push can end in `error from registry: denied`
   while ghcr.io creates the package. Run `gh run rerun <run-id> --failed` once.

7. **You: image packages.** The first push creates `ghcr.io/tiserrr/gymtracker-api` and
   `gymtracker-web`. In GitHub (Packages > each package > settings) check that the repository has
   access (Actions: write) and choose the visibility. They contain no secrets (built from this
   public repository); private is the safer default, and the deploy logs in either way.

8. **You: exercise library.** After the first deploy (it starts the database and runs the
   migrations), load the exercises and their pictures into the `media` volume:
   ```
   ssh -t ubuntu@<server> 'sudo -u deploy sh -c "cd /opt/gymtracker && docker compose --env-file .env \
     --env-file image.env --env-file edge.env --profile tools run --rm seed"'
   ```
   Safe to repeat (rows are upserted, pictures already present are skipped).

9. **You:** after the first nightly backup, install the Mac pull and run the restore drill
   (see Backups).

## Deploying

Merge to `main`. The `docker` job pushes `ghcr.io/tiserrr/gymtracker-{api,web}:<sha>`. The `deploy`
job (environment `production`, one at a time):

1. copies `docker-compose.yml`, `remote-deploy.sh`, `backup.sh`, `postgres-roles.sh` and `roles.sql`
   to `/opt/gymtracker/`, and `edge-site/gymtracker.caddy` (with the domain filled in from
   `GT_DOMAIN`) to `/opt/edge/sites/gymtracker.caddy.new`;
2. runs `remote-deploy.sh <sha>` over SSH, with the GitHub token on stdin. It refuses anything but a
   full commit SHA, logs in to ghcr.io, writes `IMAGE_TAG=<sha>` to `image.env.new`, writes the edge
   Caddy's address on the `edge` network to `edge.env` (`EDGE_PROXY_IP`, the only address our Caddy
   believes forwarded client addresses from), pulls and runs `up -d --wait`. Only when the new
   release is healthy does `image.env.new` replace `image.env` (so after a failed deploy `image.env`
   still names the last good release). Then it swaps in the new site file, validates and reloads
   the edge, restoring the previous file on failure. Finally it removes our dangling images (a
   prune filtered by our images' label) and older GymTracker releases, keeping the current and the
   previous one; other apps' images are never touched;
3. runs `smoke.sh --headers https://<domain>` for up to 2 minutes;
4. tags the deployed images `latest-deployed` (the weekly security scan checks those).

### When a deploy fails

If the new release is not healthy, the script starts the last good one again: its images (still on
the server) with the stack file it ran with (`docker-compose.good.yml`, kept by each good deploy).
The deploy job still fails, and its last line says which release is running, or that the app is down.
If only the pull failed, the running containers are not touched. Why the release failed is in
`/opt/gymtracker/failed-release.log` (the API's last 200 lines, for `deploy` only, gone with the
next good deploy). A first release has nothing to go back to.

This does not cover a release that starts healthy and then fails the smoke test: see Rollback.

### Migrations

Migrations run when the API container starts, as the owner role, all in one transaction: one that
fails changes nothing. They are frozen from the first deploy on: change the schema only with new
migrations.

**No migration is ever run backwards by a deploy**: that could throw away what people logged. So a
release brought back may run on a newer schema. It is therefore started without its own
`alembic upgrade head`, which stops at a migration it does not know (`docker-compose.back.yml`,
written by the script). And every migration must leave the release before it working: add first, and
remove or rename only in a later release, once nothing uses the old form.

If the edge Caddy is restarted and gets a new address, our Caddy stops believing its forwarded
addresses until the next deploy: every visitor then shares the edge's address for rate limits
(nothing can be spoofed). Re-run the last deploy job to fix it.

## Compose by hand

Only `deploy` can enter `/opt/gymtracker`. Every command below that says `dc` needs this line first, in the same
terminal on the server:
```
dc() { sudo -u deploy sh -c 'cd /opt/gymtracker || exit 1; if [ -f docker-compose.back.yml ]; then set -- -f docker-compose.back.yml "$@"; fi; exec docker compose --env-file .env --env-file image.env --env-file edge.env -f docker-compose.yml "$@"' dc "$@"; }
```

`docker-compose.back.yml` is there while an older release runs on a newer database: after a failed deploy, or
after going back by hand over a migration. It starts that release without migrating. `dc` sees it by itself;
without it the older release would stop and the app would be down. The next good deploy removes the file. Delete it
yourself (`sudo -u deploy rm -f /opt/gymtracker/docker-compose.back.yml`) before you start a newer release by hand,
because that one needs its migrations. For a backup it depends on the day it was made ("Restore into production").

## Rollback

Rollback never touches the edge's own files or other apps.

**Look first at the migrations.** Every normal start runs `alembic upgrade head`. An older version does not know a
newer migration, stops with "Can't locate revision", and the app is down. Compare the last file in
`backend/migrations/versions` of both versions:

- **`docker-compose.back.yml` is there:** the database is newer than the version now running, whatever the
  files say. Go back only by hand, and keep that file.
- **The same:** go back in either way below.
- **A migration came since:** only by hand, with the file that starts the older version without migrating, and
  only if that version works with the newer schema. Every new migration must leave the version before it
  working ("Migrations" above), but only that one: for an older version, look at what the migrations changed.
- **It does not work with the newer schema:** mend it with a new version. Migrations are never reverted. The last way
  out is a backup from before the migration, and it loses everything since: set `IMAGE_TAG` in `image.env` to
  the older version and run `dc pull` first, then restore. With the newer version still named there, the
  restored data would be brought forward again.

The ways:

- Easiest: in the Actions tab, re-run the `deploy` job of an earlier successful run on `main`. Its
  images are still in ghcr.io, and it ships that commit's compose file and site file. A compose file from
  before 2027-01-02 has no limit for the containers' logs, which hold IP addresses. The job also ships that
  commit's own `remote-deploy.sh`. One from before this script brought releases back then leaves the app
  down if it does not start: go back to such a release by hand, as below.
- By hand (when GitHub is unavailable), with the full 40-character SHA and a personal token with
  `read:packages` typed at the prompt. **If a migration came since that release,** do the step marked so. If
  none came, leave it out:
  ```
  ssh -t ubuntu@<server>
  echo IMAGE_TAG=<good-sha> | sudo -u deploy tee /opt/gymtracker/image.env
  sudo -u deploy docker login ghcr.io -u <github-user>
  # paste dc() here ("Compose by hand")
  # only if a migration came since that release:
  echo 'services: {api: {entrypoint: ["sh", "-c", "alembic() { :; }; . /usr/local/bin/api-entrypoint"]}}' | sudo -u deploy tee /opt/gymtracker/docker-compose.back.yml
  dc pull && dc up -d --no-build --remove-orphans --wait
  sudo -u deploy docker logout ghcr.io
  ```

- Do not cancel a deploy that is running: it could stop between the release that failed and the one
  brought back. Let it end, then run it again.
- After going back by hand or with such an older job, tell the script what runs now. In
  `/opt/gymtracker`, as `deploy`: `cp docker-compose.yml docker-compose.good.yml`. After such an older job
  also `rm -f docker-compose.back.yml`: it does not remove the file itself.

## Backups and restore drill

- **Server, nightly.** `gymtracker-backup.timer` runs `/opt/gymtracker/backup.sh` as `deploy` at
  03:30 (MealPlan's runs at 03:00). It pipes `pg_dump -Fc` through `age` to the public key in
  `/opt/gymtracker/backup-recipient.txt` and writes `/var/backups/gymtracker/gymtracker-<UTC>.dump.age`
  (0640, group `ubuntu`); a dump is renamed into place only when complete; dumps older than 14 days
  are deleted. The backups hold health data, so they are never stored unencrypted, and the server
  cannot decrypt them.
  Check: `ssh ubuntu@<server> 'systemctl list-timers gymtracker-backup.timer; ls -l /var/backups/gymtracker'`.
  Run one now: `sudo systemctl start gymtracker-backup.service`; logs: `journalctl -u gymtracker-backup.service`.
- **You: Mac, daily.** Install the launchd agent once (and again after every change to
  `pull-backups.sh`, because launchd runs a copy in `~/Library/Application Support/GymTracker`):
  ```
  bash deploy/install-backup-pull.sh ubuntu@<server>:/var/backups/gymtracker/
  ```
  At 09:30 it pulls new dumps into `~/GymTrackerBackups/`, deletes local copies older than 30 days,
  and shows a macOS notification when the pull fails or the newest dump is older than 2 days. The
  Mac's SSH key for `ubuntu@<server>` must work without a prompt (key in the agent or keychain).
- **You: restore drill** (once after the first nightly dump, then now and then):
  ```
  bash deploy/restore-check.sh ~/GymTrackerBackups/gymtracker-<UTC>.dump.age
  ```
  It decrypts with `~/.config/gymtracker/backup.key`, restores into a throwaway
  `pgvector/pgvector:pg17` container, prints the row count of every table and removes the container.
- **Restore into production** (data loss). If `docker-compose.back.yml` is there ("Compose by hand"), a backup made
  after it holds the newer schema, so the file must stay; for an older backup it must go. Decrypt on the Mac and
  copy the dump over:
  ```
  age -d -i ~/.config/gymtracker/backup.key ~/GymTrackerBackups/gymtracker-<UTC>.dump.age \
    | ssh ubuntu@<server> 'umask 077; cat > /tmp/restore.dump'
  ssh -t ubuntu@<server>
  # paste dc() here ("Compose by hand")
  # only if docker-compose.back.yml is there and the backup is older than that file (ls -l):
  sudo -u deploy rm -f /opt/gymtracker/docker-compose.back.yml
  dc stop web api
  dc exec -T postgres psql -U postgres -c 'DROP DATABASE gymtracker' -c 'CREATE DATABASE gymtracker OWNER gymtracker'
  dc exec -T postgres pg_restore -U postgres -d gymtracker --exit-on-error < /tmp/restore.dump
  dc up -d --no-build --wait
  shred -u /tmp/restore.dump
  ```

## Settings in `/opt/gymtracker/.env`

Every value is described in `.env.example`. After a change, apply it with
`dc up -d --no-build --wait` ("Compose by hand").

- **You: Google sign-in.** In Google Cloud Console create an OAuth client (type "Web application")
  with the authorised redirect URI `https://<domain>/api/v1/auth/google/callback`. Put its ID and
  secret in `GT_GOOGLE_CLIENT_ID` and `GT_GOOGLE_CLIENT_SECRET`. With both empty the sign-in page
  hides the Google button.
- **You: sign-in emails.** Create an account with a transactional email provider with SMTP and a
  free tier (spec §16), and verify the sending domain there: add the SPF and DKIM records it
  gives you at the DNS provider (and a DMARC record if it suggests one). Set `GT_EMAIL_BACKEND=smtp`, `GT_SMTP_HOST`, `GT_SMTP_PORT`
  (587, STARTTLS), `GT_SMTP_USER`, `GT_SMTP_PASSWORD` and `GT_SMTP_FROM_ADDRESS`. Until then the
  backend is `console`, which sends nothing and, in production, logs no link: only the demo and
  Google sign-in work.
- **Rotating a database password.** The passwords in `.env` are applied when the database is first
  created only. To change `GT_DB_APP_PASSWORD` later, edit `.env`, then recreate Postgres so it sees
  the new value, set it on the role (the password never appears on a command line) and restart:
  ```
  # paste dc() here ("Compose by hand")
  dc up -d --no-build --wait postgres
  dc exec -T postgres bash -c 'echo "ALTER ROLE gymtracker_app PASSWORD :'\''pw'\'';" | psql -U postgres -d gymtracker -v pw="$GT_DB_APP_PASSWORD"'
  dc up -d --no-build --wait
  ```
  The owner password works the same way (role `gymtracker`, variable `GT_DB_OWNER_PASSWORD`).

## Security notes

- Every container drops all Linux capabilities, cannot gain privileges and has a read-only root
  filesystem (writable: tmpfs `/tmp`, and the `pgdata` and `media` volumes); memory limits:
  postgres 512 MB, api 384 MB, web 64 MB (revisit at stage 3). The API and web run as uid 10001,
  Postgres as its own `postgres` user.
- The API connects as `gymtracker_app` (no `BYPASSRLS`); migrations and the seed use `gymtracker`,
  which owns the database and has `BYPASSRLS` but is not a superuser. The superuser is used only
  inside the Postgres container (backups, maintenance).
- Every container on `edge` can reach every app's web container. Our Caddy believes forwarded
  client addresses only from the edge Caddy (`trusted_proxies` = `EDGE_PROXY_IP`) and overwrites
  `X-Real-IP` and `X-Forwarded-For` towards the API; uvicorn believes them only from our own
  network (`172.30.77.0/24`). Nothing authenticates by network position.
- TLS ends at the edge Caddy (automatic certificates, TLS 1.2+). On plain http, pages redirect to
  https and the API answers 403 instead of redirecting (ASVS 4.1.2). Behind the edge, traffic stays
  on the server's private Docker networks without TLS: accepted for one host (ASVS 12.3.1, 12.3.3).
- Images are scanned with Trivy in CI and weekly (`scan-image.sh`); accepted findings live in
  `/.trivyignore.yaml` with a reason and an expiry date.

## Local production-like run

```
docker network create edge        # once
docker compose --env-file deploy/local.env.example -f deploy/docker-compose.yml -f deploy/docker-compose.local.yml up -d --build --wait
bash deploy/smoke.sh --headers http://localhost:8080
docker compose --env-file deploy/local.env.example -f deploy/docker-compose.yml -f deploy/docker-compose.local.yml --profile tools run --rm seed   # optional: exercises and pictures
docker compose --env-file deploy/local.env.example -f deploy/docker-compose.yml -f deploy/docker-compose.local.yml down -v
```

The project is `gymtracker`, separate from the development stack (`gymtracker-dev`). Set `HTTP_PORT`
to publish another port. To try the backup and the restore drill locally: make a throwaway key
with `age-keygen` in a scratch folder, put its public key, `local.env.example` (as `.env`), `image.env`
(`IMAGE_TAG=local`), `edge.env` (`EDGE_PROXY_IP=127.0.0.1`) and `docker-compose.yml` in a scratch
"app" folder, run `APP_DIR=<app folder> BACKUP_DIR=<folder> bash deploy/backup.sh`, then
`AGE_IDENTITY=<throwaway key> bash deploy/restore-check.sh <folder>/gymtracker-*.dump.age`.
