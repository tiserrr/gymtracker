# Redesign 3 follow-ups

Open items found while building `redesign-3` (December 2026). Each item says what happens, how
to see it, and what to do.

| Id | Item | What to do |
|---|---|---|
| R3-1 | Coverage reads low for backend code after an `await`: `today_board.py` shows 63%, and 97% with `concurrency = ["greenlet", "thread"]`. The modules on the 100% list are not affected | Add the setting to `[tool.coverage.run]` in `backend/pyproject.toml` and raise the floor, as its own change |
| R3-2 | A workout the server has counted, then reopened without signal, or deleted before the server has confirmed it, stays in Today's blocks, plates and totals until the next answer. Today and Lift still show the same "to go". Steps: finish and sync; go offline; add a set; open Today | Accepted. A list of sessions to leave out, as Today's own answer has, would close it |
| R3-3 | A set corrected without signal, followed by an answer worked out before the correction, shows the old figures until the next refresh (near R2-1) | Accepted |
| R3-4 | Two open tabs share the phone's storage but not the order of requests, the turn for saving or the sign-out signal. An older answer in one can replace a newer one from the other; a save waiting in one tab while another signs out is still stored | Rare. A `BroadcastChannel` or a counter kept in the database would close it |
| R3-5 | D1: a workout deleted on another device while it is open here comes back with the next set. Steps: log a set and sync; delete the workout on the other device; log another set here. If this phone had not let go of it, the server gets only the new set | Needs a record of deletions on the server, and a decision whether the workout should return |
| R3-6 | A workout deleted here, created again by another device and deleted here a second time while a read is on its way: the late answer clears the second mark | Rare. Keep a number in the mark |
| R3-7 | The "reopened" mark can be set for a finish that was never stored. Steps: finishing fails to save, reopening fails too, then a save works; another device finishes the workout before the next sync; this phone still offers Resume | Rare: two failed saves and a second device |
| R3-8 | A change that could not be saved is held in memory and tried again every few seconds, but closing or reloading the tab, or being signed out by the server (a full page load), loses it. It matters only after a save has failed; "Could not save on this phone" shows until then | Owner's choice: a browser's own "Leave page?" warning is possible, but its words cannot be chosen |
| R3-9 | A finish that could not be saved is not counted on Today until it is. Steps: fill the phone's storage; finish a workout; open Today. It offers the same day again; starting it fails and blames the connection. About 5 s after storage works again Today is right. A second workout can be started only in those seconds | Say "storage" in the message; leave the rest |
| R3-10 | Pain can come back to this phone (never to the server) after consent was withdrawn on another device. Steps: log a set with pain and let it be stored; make a later change fail to save; sync, which removes the pain here; leave the workout and open it again before the next try works | Clean the held states when a sync answer removes pain, as withdrawing consent here does |
