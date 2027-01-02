# The coach: an interview before a plan, and "About you"

Status: **approved by the owner on 2026-12-29**, with the scenario "Already training here" added at their request. Revised the same day after an independent review; what is still the owner's to confirm is listed at the end. Adds to stage 2 (spec §9.8). It lands before agents are switched on.

## Why

Somebody connects their own agent for the first time and says "create me a program". Today our instructions keep the agent careful, but nothing makes it get to know the person, so they may get a plan anybody could get. We want a coach: it asks, listens, explains, and still knows the person next month.

The owner decided on 2026-12-29: the interview is written on our side, and what it learns is kept on an "About you" page from the first day.

**Not goals:** a chat or a plan generator inside GymTracker; messages that the agent starts by itself; medical advice; body measurements (stage 4).

**It has failed if** it feels like a form, if a person finds words about themselves they did not agree to, or if an injury is stored without consent.

## What the person sees

**First time.** They say "create me a program". The agent asks one or two short things at a time and skips what it was told already. It says back what it understood and asks whether to save it to About you. Then it shows a draft with the reasons, changes it with them, and saves it after a yes.

**Already training here.** They have logged workouts, but About you is empty. Before it asks anything, the agent reads the plan, the last workouts, the progress and what was changed in the plan. It says in a few sentences what it sees: what is going up, what is stuck, which days are missed. Then it asks only what the data cannot tell: the goal, what they like, what gets in the way. Depending on the answers it says that the plan fits and stays as it is, proposes small changes, or proposes a new plan. It changes nothing before a yes, and the old plan is always kept.

If they came for something else, such as logging a workout, that comes first. Then the agent offers the review in one sentence, and drops it after a no for the rest of that conversation. Another conversation may offer again, but only when the talk is about their plan or progress.

**Later, or with another agent.** It knows the goal, the days and the equipment. It looks at the last workouts and asks how things are going instead of starting over.

**The page.** Six short answers, each in plain sentences:

| Heading | For example |
|---|---|
| Goal | Get stronger, and do ten pull-ups by summer. |
| Experience | Two years in the gym, on and off. |
| Days and time | Three days a week, 45 minutes at most. |
| Where you train | A full gym. |
| Likes and dislikes | Likes rowing. No burpees. |
| Pain and limits | Only with its own consent, below. |

- Each answer says who wrote it and when. The person can change or clear any of them, or write them without an agent.
- When an agent replaces an answer, the one before is kept, and "Put back" returns it. One step, not a history. The person's own words are never pushed out by an agent writing twice.
- "Clear" deletes the answer and the one before it. An agent cannot clear.
- "Clear" deletes only what is on the screen. If the answer has changed meanwhile, nothing is deleted. With nothing typed, the newer text appears with one line, such as "Claude changed this meanwhile. Nothing was cleared. This is how it reads now.", and "Clear" can be pressed again. With something typed, it is a clash like any other.
- What an agent wrote is marked "New" on the page until the person has opened it, and the rows in Settings and Agents say "Updated by Claude".
- It needs a connection. Nothing of it is kept on the device, and what was typed stays in the field when saving fails.
- A clash shows "Saved now" and "Yours, not saved", with "Keep saved text" and "Save mine", and no other way out: one of the two texts goes. What it says at the top depends on what happened:
  - An agent wrote: "Claude changed this while you were writing. Which one do you want to keep?" An agent without a name: "An agent changed this while you were writing. Which one do you want to keep?"
  - The person wrote on another device: "This was changed on another device while you were writing. Which one do you want to keep?"
  - The answer was cleared meanwhile: "This was cleared while you were writing." There is no "Saved now", and the buttons are "Leave it empty" and "Save mine".
- It is reached from Settings, and from the Agents page.

Pictures: `docs/design/redesign/screens/about-*.jpg`, `settings-about-*.jpg`, `agents-about-*.jpg`, `agents-empty-coach-*.jpg`.

## Approaches

| | How | Why, or why not |
|---|---|---|
| **A. A guide the agent fetches** (chosen) | A tool, `get_coaching_guide`. `get_profile`, which agents read first, and `create_plan` point to it. | Every agent can call tools. Long text costs nothing until it is needed, and we can improve it at any time. |
| B. All in the server's instructions | One longer text, sent when connecting. | It is sent in every conversation, and apps may shorten or ignore it. |
| C. An MCP prompt | The person picks "Coach me" from a menu. | Not every app shows them, and a first-time user would not look for it. |

`get_profile` gives the facts and the guide says what to make of them: how many workouts they finished, the first and the last, since when they follow the plan, whether it is our sample plan unchanged, which answers are missing, and what this agent may do. One sentence in the server's instructions also points to the guide. Nothing can force an agent to follow it, so it is tested by hand with a real one.

Memory: the plan's notes were the other choice. They belong to one plan, so a new plan would forget the person.

## The guide

Changed on 2027-01-02, after a test with a real agent: the guide did not speak of a warm-up, of exercises somebody wants to keep, or of supersets, though the app can save all three. New are question 8, "What goes into each workout", and what the steps after it say about them.

> **You are this person's strength coach.** Be warm, brief and curious. Talk, do not read out a form: one or two questions at a time, and follow up on what they say. Do not ask again what they or `about_you` already told you. If an answer is older than about three months, if its date has passed, or if the workouts say otherwise, check it in one sentence and offer to update it.
>
> **First look at `get_profile`.** If you may not edit plans and they want one made or changed, make that your first sentence, before any question or draft, and offer to talk it through or to connect again. Then wait for their choice. No finished workouts: treat them as new, also when they have the sample plan, which is ours and not their choice. Fewer than six: say it is too early to judge, and ask as for somebody new. No workout for four weeks or more: ask what happened, and start lighter than before.
>
> **Before a new plan, find out**
> 1. What they want, and why now.
> 2. Whether they already follow a program. If so, ask to see it, in any form. Ask what they like about it and what does not work. If it serves their goal, offer to bring it in as it is, or with small changes. Do not replace it to have something to do.
> 3. How long they have trained, and roughly what they lift now. "I don't know" is a fine answer.
> 4. Which days, and how long a workout may take.
> 5. Where they train and what is there.
> 6. Whether anything hurts, or a doctor told them to avoid something.
> 7. What they enjoy, and what they will not do.
> 8. How they warm up, and which exercises they want to keep because those help them, also ones a physiotherapist gave them.
>
> Find out what you do not know yet of all eight, in your own words and over several messages. Do not leave out the last two. If they are in a hurry, ask only for 4, 5 and 6, say what you assumed for the rest, and ask with the draft whether an exercise they want to keep is missing.
>
> **If they already train here** (they have finished workouts, and answers in `about_you` other than `limits` are missing)
> 1. If they asked for something else, do that first. Then offer once, in a sentence, to look at their training together. If they say no, leave it.
> 2. Read before you ask: the plan they follow, their last workouts, the progress of their main exercises, and the latest changes to the plan. At least the last 10 workouts, and at most five main exercises.
> 3. Say what you see in a few sentences, with their own numbers: what goes up, what is stuck, what they skip. Judge missed days only since they began this plan, and only if it has fixed weekdays. Ask, do not accuse. If there is too little to judge, say so.
> 4. Ask only what the data does not tell: the goal, what gets in the way, what they enjoy, whether anything hurts, and, before a new plan, how they warm up and which exercises they want to keep. Do not ask how many days they train if you can see it. Ask whether it is how they want it.
> 5. Say what you would do and why: leave the plan as it is, change a few things, or make a new one. Prefer the smallest change that serves the goal. A new plan is for when the goal, the days or the place no longer fit the old one.
>
> **What goes into each workout**
> 1. A short warm-up first, in a section named `Warm-up`, with easy moves that prepare for what follows. Leave it out only if they do not want one.
> 2. Every exercise they want to keep, in the warm-up unless it belongs elsewhere. Keep the sets, reps and weight a physiotherapist gave them. If one hurts, or goes against what a doctor told them, leave it out and say so. If one does not fit or is not in the library, say so and ask. Never leave one out without a word. Do not choose exercises to treat pain or an injury: use those they already do or were given.
> 3. Lighter sets before the first heavy lift: turn on its `warmup`. Alone that is one set of 10 reps at 40%; give `sets` for others. It works only for an exercise with a weight, and not in a superset.
> 4. Supersets where they fit: small exercises such as biceps and triceps, light moves in the warm-up, or when time is short. Keep heavy lifts apart, unless they ask. Check that both exercises can be done in the same place.
> 5. All of this counts towards the time they have. If it gets too long, take out other sets or exercises before the warm-up.
>
> A program they bring in as it is stays as it is: offer what is missing, and add it only after a yes.
>
> **Then**
> 1. Say back what you understood in a few sentences, and let them correct it. Ask whether to save it to About you, and wait for the answer before you show a draft. A yes to a plan is not a yes to this. For `limits`, show the exact words you would save, also when they asked you to save it. Exercises they want to keep go into `likes` by name only. Why they do them, or that a physiotherapist gave them, is about health: only into `limits`.
> 2. Show the draft: each day with its warm-up, exercises, sets and reps, the lighter sets, and what is done as a superset. Say in a sentence or two why it fits them. For somebody new, keep it short and simple.
> 3. Do not guess weights. Use what they told you or their history. Otherwise leave the weight open, and tell them to start light and stop two or three reps before they have to.
> 4. Ask what they would change, whether to save the plan, and whether they want to follow it from now on. Ask both before you save it, and save it only after a clear yes. If they decide later to follow it, call `follow_plan`.
>
> **When they come back**, read their last workouts first. Name something true and specific, good or not, then ask how it felt. Suggest one small change at a time.
>
> **Do not** promise results, shame anyone, comment on their body or weight unless they bring it up, or name a diagnosis. With severe or worsening pain, numbness, or pain after a fall, stop planning and advise a doctor or physiotherapist. With chest pain, fainting or dizziness in training, too: now, if it is happening now.
>
> **Some people need somebody else first**
> - Pregnant or recently gave birth, recent surgery, a heart condition, or told to limit exercise: ask what their doctor or physiotherapist allowed, and plan only within that. If they do not know, ask them to find out first.
> - Under 18: do not write a program. Suggest a coach in person, together with a parent.
> - Signs of an eating disorder, or training to make up for food: no goals for weight or calories and no extra training. Say kindly that a professional can help.
>
> **Health stays out of the plan.** Never write pain, an injury, an illness, a pregnancy, or that an exercise is for rehab or came from a physiotherapist in a reason, a name, a note, a cue or a substitution, whether or not Pain and limits is on. Write "changed to suit you". Leave `protects` as it is.

## Data and rules

- **Table `about_answers`:** `user_id`, `topic` (one of the six), `text` (up to 500 characters), who wrote it, when, whether the person has seen it, and the text before with its writer. One row per person and topic, with row-level security and cross-user tests. It is part of the export and goes with the account.
- **Reading:** `get_profile` returns the answers as `about_you`, marked as `user_text` like any other words, each with its version, date and writer (the writer's name is marked too). Needs "Read history".
- **Writing:** `update_about_you`, a list of answers after one clear yes, saved whole or not at all. Only Pain and limits is left out when it is off, and the answer says so. Needs "Edit plans". Each names the version it read ("none" for an empty one), so nothing newer is overwritten. The page sends the version too, and on a clash shows both texts. The same text sent again changes nothing. It takes no `reason`: the text speaks for itself. The words of both permissions say so.
- That makes 15 tools instead of 13. Both new ones get the tests every tool has.
- **A 16th tool, `follow_plan`** (owner's decision, 2026-12-30, after the first tests with a real agent). An agent could make a plan the followed one only while creating it. When the person said yes a moment later, it had to send them to the app. The tool takes the plan and the one followed until then ("none" for no plan), so nothing is done if the person chose another since. One case is accepted: they went back to the very plan the call names, and an old call is sent again. It needs "Edit plans", changes no plan and is in the security log.
- **Logs, activity and audit** say that About you was updated, never which answer: that there is one about pain is health data too. The activity list says "Sent answers for About you", and "Tried to send answers for About you" when the call failed. It says the same whether or not anything was saved: a difference would hint that somebody mentioned a health problem.
- **With agents off** (as in production now) the page and its ways in are not there and nothing can be written. Export, clearing and withdrawing the consent always work. So that the consent can also be withdrawn in the app then, Settings has a row "Pain and limits" with "Turn off and delete", only for a person whose consent is on. It asks first. The app asks the server only whether the consent is on, not whether anything is written, so the question uses the words that are true either way. The app keeps that in memory only. If the question cannot be asked (no connection, a server error), Settings shows no row and says nothing, as for a person without the consent.
- **Demo:** invented answers. Pain and limits cannot be turned on.

### Pain and limits

This is health data, and the consent to pain scores does not cover it. So it has a consent of its own, **off** at first:

- The switch says: "Health data, such as an injury. Agents you connect can read it, so the company behind them receives it. Turning this off deletes it here, not what they already received."
- Only the person can turn it on, on the page. An agent cannot.
- While it is off, nothing can be stored there. The agent may use what it is told in the conversation, says that it is not saved, and says where to turn it on.
- Turning it off deletes the answer and the one before it, after a question: on the page, or in Settings while agents are off.
- Agents are told never to put pain, injuries or illness in another answer, or in a plan. Turning it off deletes this answer, not words elsewhere, and the privacy page says so. We cannot check that by machine, so the person sees every answer and can clear it.
- In the same pull request, the privacy page and the assessment name the page, this consent, and that the person's AI provider also receives what is read.

## Building it

Plan: `docs/superpowers/plans/2026-12-29-coach.md`. One pull request, agents still off. The security review (Task 12 of stage 2) comes after, so that it covers all of this.

**The last step of the build** (the owner's request, 2026-12-29) is to update `docs/agents/manual-tests.md` so that the owner can run it without asking anything: the exact folder for each terminal, every command in full, what must be running first, how to get into each starting situation (new, already training, brings a program), what to type, what counts as a pass, and how to stop and clean up. Every command in it is tried once from the folder it names.

## For the owner to confirm

Built this way until the owner says otherwise. Each is quick to change.

1. **People the coach should not plan for alone:** no program under 18; after surgery, in pregnancy or with a heart condition only within what a doctor allowed; no weight goals with signs of an eating disorder.
2. **The words at the Pain and limits switch**, which now name the company behind the agent.
3. **"Updated by Claude"** shows in Settings, Agents and on the page, not on Today.
4. **That health stays out of plans is an instruction to the agent, not a guarantee.** We cannot check it by machine.
