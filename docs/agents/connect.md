# Connect your own AI agent

An AI agent such as Claude can read your training in GymTracker, change your plan with you and log a workout
you tell it about. You let it in yourself, choose what it may do, and can end it at any time.

*Checked on 2026-12-30 against Anthropic's help pages (links below). Apps change: if a button has another name
now, the help page is right.*

## Before you start

- You need your own GymTracker account. An agent cannot connect to the demo.
- **What an agent reads goes to the company behind it.** With "Read history" it gets your plans, workouts,
  progress and About you, with the notes in them as you wrote them. Pain scores, and Pain and limits, only if
  you switched those on. If you wrote about your health in a note, the agent reads that too. The privacy page
  in the app says it in full.
- Find the address: in GymTracker open **Agents** (on a phone: **Settings**, then **Agents**) and choose
  **Copy** beside "Address for your agent". It ends in `/mcp`. If there is no Agents page, agents are not
  switched on yet.

## Claude (claude.ai, the desktop app, the phone)

Do this once on claude.ai in a browser. After that the connector is there in Claude's desktop and phone apps
too.

1. Open **Customize**, then **Connectors**.
2. Choose **Add**, then **Add custom connector**.
3. Paste the address and choose **Continue**. Leave the rest as it is and choose **Add**.
4. Choose **Connect**. GymTracker opens. Sign in if it asks you to.
5. Look at the page before you choose **Allow**:
   - Does it say "Verified address: claude.ai"?
   - Is it your account that is named?
   - Turn off what you do not want. "Read history" is needed for the other two.
6. In a chat, choose **+**, then **Connectors**, and switch GymTracker on. Then ask, for example: "What does my
   training plan look like this week?"

Good to know:

- On Claude's free plan you can have one custom connector.
- In a Team or Enterprise account, an owner has to add the connector first. Then you choose Connect.
- Claude asks before it uses a tool. "Allow always" means that it no longer asks for that tool. That is fine for
  tools that only read. For those that change something, think about whether you want to be asked.

Help page: [Get started with custom connectors](https://support.claude.com/en/articles/11175166).

## Claude Code (in the terminal)

1. Put your address in place of `<address>`:

   ```sh
   claude mcp add --transport http gymtracker <address>
   ```

   This adds it for the folder you are in. With `--scope user` it is there in every folder.
2. Start `claude`, type `/mcp`, choose **gymtracker**, then **Authenticate**. The browser opens.
3. GymTracker says "Continue only if you started this yourself", because the answer goes to a program on your
   computer. You did just start it, so choose what it may do, and then **Allow**.

### Its permission questions

Claude Code asks before it uses a tool of a connector. That question comes from Claude Code and not from
GymTracker, so we cannot switch it off for you. You can.

**The simplest way:** when it asks, choose the answer that says not to ask again. That counts for the tool in
question.

**In advance:** write rules into a settings file. `~/.claude/settings.json` counts everywhere,
`.claude/settings.json` only in the folder it is in. `gymtracker` in the rules is the name you gave in step 1.

| You allow | The rules | What it means |
|---|---|---|
| Only reading | `mcp__gymtracker__get_*`, `mcp__gymtracker__search_*`, `mcp__gymtracker__list_*` | Claude looks at your plan, workouts, progress and About you without asking. It still asks before every change. **We suggest this one** |
| Everything | `mcp__gymtracker__*` | Claude Code never asks. Claude is told to get your yes in the chat before it changes something, but nothing forces it to. You see each change to your plan in the app and can undo it, and you can correct or delete a workout it logged. It can then also add exercises and rewrite your answers on About you without a question; you can put an answer back. If it makes another plan the one you follow, the app does not announce that: look at the list of what it did |

Only reading, as a whole settings file:

```json
{
  "permissions": {
    "allow": [
      "mcp__gymtracker__get_*",
      "mcp__gymtracker__search_*",
      "mcp__gymtracker__list_*"
    ]
  }
}
```

If the file is there already, add the three lines to its `allow` list. `/permissions` in Claude Code shows the
rules that count. A rule under `deny` or `ask` is stronger than one under `allow`.

These rules only decide whether Claude Code asks you. What the agent may do at all is what you allowed in
GymTracker: without "Edit plans" it cannot change a plan, whatever the file says.

Help pages: [MCP in Claude Code](https://code.claude.com/docs/en/mcp),
[permissions](https://code.claude.com/docs/en/permissions).

## Another agent

We have not tried any other agent yet, so we cannot promise that one works. It needs to:

- connect to an **MCP server at a web address** ("remote", "HTTP" or "Streamable HTTP"). One that can only start
  programs on your computer will not do;
- **sign in through the browser** (OAuth). GymTracker gives out no API keys. If an agent insists on a key or a
  token, it cannot connect.

If it can do both: look in its settings for where to add a connector or MCP server, paste the address, and sign in
when the browser opens.

If the page says "This app did not verify its web address", anybody could have chosen the name you see. Go on only
if you started this yourself just now, and look at where the answer goes.

If the page shows a verified address and also says "The answer goes to …" with another website, one site speaks for the
agent and another gets the access. Go on only if you know both.

## See what it does, change it, end it

On the **Agents** page, choose the agent:

- **What it did:** a list for the last 90 days. A change to your plan is also shown on Today or in the plan, with
  Undo.
- **Change permissions:** you can take one away, and it counts at once. To give one back, connect the agent again.
- **Disconnect:** it loses access at once. What it changed or logged stays.

An agent stays connected for as long as it is used. After 30 days without use it has to ask you again. Signing out
of GymTracker does not disconnect it.

Disconnecting does not delete what the agent has already received. For that, ask the company behind it, or delete
the chat there.

Remove it on the other side too:

- **Claude:** **Customize**, **Connectors**, the connector, the three dots, **Remove**.
- **Claude Code:** `claude mcp logout gymtracker`, then `claude mcp remove gymtracker`.

## If it does not work

| You see | What to do |
|---|---|
| "Couldn't connect" in GymTracker | Go back to the agent and begin again. The question is only good for 30 minutes |
| The agent says that a permission is missing | Connect it again and turn that permission on |
| The agent says it is no longer connected | Connect it again. It was disconnected, or not used for 30 days |
| Nothing of your training is there | Look at which account the Connect page names. You may have two |

Next: [bring in a plan you have already](import-your-plan.md).
