# Going live: stage 2, agents

The checklist for switching agents on. Commands live in the runbook,
[`deploy/README.md`](../deploy/README.md); only what is new is written out here.

- **Owner** merges, decides, and tries it with their own account.
- **Claude, with the owner's yes** means a command run on the server only after the owner agrees to it in
  that session. A yes from an earlier day or from another chat does not count.

`<server>` and `<domain>` stand for the real values, which are never written into the repository.

**The code and the switch are two steps.** The merges bring the code with agents off. The app stays as it is,
and nothing for agents is reachable. Only `GT_AGENTS_ENABLED=true` opens the door, days later if the owner likes.

## Before

1. [ ] **Owner:** the tests by hand with a real agent ([`agents/manual-tests.md`](agents/manual-tests.md)) are
   passed, or what failed is fixed and tried again.
2. [ ] **Owner:** read [`security/asvs-stage-2.md`](security/asvs-stage-2.md), "The review". No high finding is
   open. Decide S2-2: should an agent's access end after a fixed time? It can be built later, but then
   everybody has to connect once more.
3. [ ] **Owner:** agree to a new line on the Connect page, or say how it should be. When one website vouches for an
   agent and its answer goes to another, the page now says "The answer goes to …", and Allow is not the dark button
   (review, S2-F1). Claude is not concerned: both are claude.ai.
4. [ ] **Owner:** read and sign [`privacy/dpia.md`](privacy/dpia.md), section 6, and read the privacy page in the
   app.
5. [ ] **Claude:** `make check` on the commit that is to be merged, and the browser tests on GitHub are green.
   GitHub's `docker` job starts the production stack twice, with agents off and on, and `deploy/smoke.sh` passes both
   times.

## The code, with agents off

6. [ ] **Claude, with the owner's yes:** look that last night's backup is there, because these
   merges change the database (runbook, "Backups and restore
   drill"). Look too whether the shared web server's log has a size limit, reading only: its rare error lines can
   hold IP addresses (`privacy/dpia.md`, R6). If it has none, the owner accepts that or has it limited there.
7. [ ] **Owner:** merge the open pull requests of stage 2, one after the other. Each merge deploys. Wait until
   one is green before the next.
8. [ ] **Claude:** watch each deploy. Its smoke test says "agents are switched off" and "nothing for agents is
   there".
9. [ ] **Owner:** open the app: Today, a plan, a past workout. There is no Agents page yet.

## The switch

10. [ ] **Claude, with the owner's yes:** on the server, set the switch in `/opt/gymtracker/.env`. The first line
   replaces an old value, the second adds it when there is none:

   ```
   sudo -u deploy sed -i 's/^GT_AGENTS_ENABLED=.*/GT_AGENTS_ENABLED=true/' /opt/gymtracker/.env
   sudo -u deploy sh -c "grep -q '^GT_AGENTS_ENABLED=' /opt/gymtracker/.env || printf '\nGT_AGENTS_ENABLED=true\n' >> /opt/gymtracker/.env"
   sudo -u deploy grep -c '^GT_AGENTS_ENABLED=true$' /opt/gymtracker/.env
   ```

   The last line must print 1. Never print the file: it holds secrets.
11. [ ] **Claude, with the owner's yes:** apply it (runbook, "Settings in `/opt/gymtracker/.env`"). The API
    restarts, which takes some seconds. A workout on a phone goes on without it.
12. [ ] **Claude:** `bash deploy/smoke.sh --headers --agents on https://<domain>` from the Mac. It checks both
    documents, that they name this very site, and that `/mcp` asks for a token.

## Trying it

13. [ ] **Owner:** connect claude.ai as in [`agents/connect.md`](agents/connect.md). The steps there come from
    Anthropic's help page and could not be tried before the site was open, so note what is different. The Connect page
    must say "Verified address: claude.ai".
14. [ ] **Owner:** ask for this week's plan. Change something small, look at it in the app, undo it.
15. [ ] **Owner:** take "Edit plans" away on the Agents page and ask for a change again: Claude must say that it
    may not. An hour later ask for the plan once more: Claude must still be connected (S2-5).
16. [ ] **Owner:** disconnect. Claude has no access from its next question.
17. [ ] **Owner:** the same with Claude Code.
18. [ ] **Claude:** look at the API's log for lines "Unexpected" and "Refused". Neither may name a person or hold
    any text.
19. [ ] **Owner:** import the real plan ([`agents/import-your-plan.md`](agents/import-your-plan.md)). Nothing of
    it goes into the repository, a test, a pull request or an issue.
20. [ ] **Owner:** if wanted, record at most 60 seconds with the invented account for `README.md`.
21. [ ] **Claude:** in `README.md`, write that stage 2 is live.

## Going back

**Something is wrong with agents: switch them off.** This is the first thing to do, and needs no deploy.
**Claude, with the owner's yes:** steps 10 and 11 with `false`, then
`bash deploy/smoke.sh --headers --agents off https://<domain>`.

- **If the last deploy failed, do not apply settings.** `image.env` still names the version before it, and that
  version may not start on the database any more (below). Set the switch in `.env`, and let the next good deploy
  apply it. Is an agent doing harm right now? Then end all connections as below: that needs no restart.
- No agent can read or change anything from the moment it is applied. The rest of the app goes on.
- What agents changed stays, and people can still look at it and undo it. A plan an agent made stays too.
- Pain and limits can still be withdrawn, in Settings.
- **Connections are only asleep.** If agents are switched on again within 30 days, they work again without a new
  question. If they must not, end them all first. **Claude, with the owner's yes** (`dc` as in the runbook,
  "Rollback"):

  ```
  dc exec -T postgres psql -U postgres -d gymtracker -c "UPDATE agent_connections SET revoked_at = now() WHERE revoked_at IS NULL"
  ```

  Everybody then has to connect anew. This way leaves no line in the security log, so note the day.

**The version itself is broken:** switch agents off first. Then mend it with a new pull request, unless the version
before has the same newest migration.

- **An older version does not start on a newer database.** At each start the API brings the database up to its own
  newest migration. A version that does not know the one that is there stops with "Can't locate revision", and the
  whole app is down. Compare the last file of `backend/migrations/versions` in both versions: only if it is the same
  can you go back (runbook, "Rollback").
- Stage 2's pull requests bring new migrations, `0014` and `0015` among them. So after they are merged there is no way
  back to the version before them, only forward. The one other way is to restore a backup from before the
  merge, and that loses everything since that night. Name the older version first, or the restored data is brought
  forward again (runbook, "Rollback").
- Within the same migrations, copies of the app that are newer than the API may miss something for a while, until they
  update themselves at the next opening with a connection.

**An agent did harm in one account:** the person undoes the change in the plan's history, corrects or deletes the
workout, and disconnects the agent. The Agents page says what it did. The security log has the connection's id and
the time.
