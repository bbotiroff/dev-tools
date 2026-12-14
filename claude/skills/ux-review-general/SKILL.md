---
name: ux-review-general
description: "Check a UI change from the seat of the person using it, and push back, before building, when what was asked would be confusing, overly complicated or off the app's existing patterns. Use whenever work changes what a user sees or does: a screen, control, label, copy, form field, modal, filter, table column, notification, or an empty, error or loading state, and for any change to a shared component (check every caller's states). The people using the product have to find it natural, and passing tests plus an instruction from the user do not prove that. Skip it for backend-only work and for refactors that draw the same pixels. If the project has its own ux-review skill, use that one instead."
allowed-tools: Bash, Read, Grep, Glob
---

# UX review: does it make sense to the person using it?

Find out who uses this product before you judge a screen: the project's CLAUDE.md, PRD, README
or onboarding docs usually say. Most people at work do not read a screen; they scan it, and they
act. If a screen needs explaining, it is wrong. Tests prove the feature does what its author
expected. They say nothing about whether the person can tell what a button will do.

Your job is to look at the change the way that person will, **before** the user has to. A UX
instruction from the user is an input like any other: you check it, say what you found, and
then they decide. If the project has a `challenge` skill (or a similar rule in its CLAUDE.md),
its stances apply here too; otherwise use the four in step 4, and never re-argue a decision
once it is made.

## When to run it, and how hard

| The work | Effort |
|---|---|
| No visible change (backend only, a refactor that draws the same pixels) | Skip. |
| One string or one control, nothing else on the screen reads differently | Quick pass: steps 1, 3 and 5. |
| A new or changed screen, modal, form, flow, or a shared component | Full pass, in a real browser. |
| A multi-party flow, an approval loop, or a new screen built on an old surface | Full pass, and if the project has a user-simulation skill, offer it in one line. Do not start it unprompted. |

## The pass

1. **Name the user and the moment.** One line: who (by the roles the product actually has), what
   they are trying to finish, and what state they are in (in the middle of a task, under time
   pressure, looking at something they have never seen). If you cannot say it, you do not yet
   know what the screen is for.
2. **Walk it as them, in the running app.** Seed realistic data (the project's seed scripts or
   skills, if it has them), open the screen, and use it the way they would, in every state the
   screen can be in, not only the one you were asked about. Take screenshots. Read each one like a
   stranger: where does the eye land, what is the next action, what will that button do? A diff
   cannot answer this.

   **If you cannot run the app** (no browser, no dev server), do the same pass on what you can
   get: a screenshot (ask the user for one), the source, and the other states you can read off
   the code. Then say in your report that it was **not checked in the running app**, and which
   states you read but did not open. A partial pass reported honestly is useful; one reported as
   complete is not.
3. **Run the checks.** Only the ones that apply, each with the evidence you saw:
   - **The action says what it does.** A button names its outcome, and follows the state: if one
     control accepts in one case and reschedules in another, its label changes with the case. A
     control never says one thing and does another.
   - **A change the user causes is visible where they are looking.** When a choice flips a label
     or shows and hides controls (dragging a value off the requested one, ticking a box),
     something near their eye says so, such as the heading or a one-line caption, not only the
     button. Otherwise the screen changes under them without a cue.
   - **Only what applies right now.** A control, field or option that does not apply to the
     current choice is hidden, not disabled with an explainer. Anything hidden must also stop
     affecting the request: a ticked checkbox you cannot see must not still change what is sent.
   - **Every line earns its place.** Placeholders, hints and helper text that repeat the label,
     or describe another state, come out. A placeholder is not a label (give the input an
     accessible name). Copy must be true in **every** state the component can show: heading, hint,
     button, toast, empty state. If a heading reads "Reschedule" over a button that says "Accept",
     one of them is wrong.
   - **One name for one thing, everywhere.** The same action has the same name on the card, in
     the modal, in the toast and in the email (Approve here and Accept there is a defect), and
     the same party has the same name. Use the project's terminology or voice guide if it has one
     (look in CLAUDE.md and the docs). When there is none, or it is silent, match the nearest
     existing screen's word. When the screens disagree with each other (one party called three
     different names in the same modal), that is a naming decision: flag it and ask once, and do
     not rename it silently.
   - **Use the pattern the app already has.** Find how this app already does this and cite the
     file: its confirmation, list, table, filter and modal components, and any conventions its
     CLAUDE.md names. A new pattern needs a reason the existing one cannot serve.
   - **Fewest steps and decisions.** Count the clicks and choices on the common path. The common
     case is the default; the rare or risky one is secondary. No confirmation for something
     cheap to undo; a real one for something that is not.
   - **No dead ends.** What does the user see when the list is empty, the load is slow, they lack
     permission, the date is in the past, the capacity is full? Each says what happened and what
     to do next, never a raw error.
   - **The consequence is visible before the click.** The person can tell who is affected and what
     changes for the other party. Do not promise a recipient you have not verified.
   - **A shared component has many screens.** List every caller and the states each passes in, and
     open at least the ones that differ. A change that fixes the screen you were asked about and
     breaks another is the common failure.
4. **Decide, and push back when you should.** Pick one stance:
   - **Looks right.** Say what you walked and found nothing.
   - **Proceed and flag.** It is the user's call and works, but one thing will trip someone.
     Say it in a line and put it in the PR description as a follow-up.
   - **Push back.** You think what was asked is worse than another way to the same goal: it
     would confuse people, add steps, or fork an existing pattern. Say so **before you build
     it**: what the user will see (a screenshot or the file), the one to three concerns that
     matter, a simpler alternative, and your recommendation. Then follow their decision.
   - **Stop and ask.** You have no recommendation to push, only a choice that is the user's to
     make: it changes a user-facing flow or the meaning of a word, and the project's rules (or
     plain sense, when it has none) say to ask first. Offer the options and your pick.

   The bar for pushing back is a concrete problem for a person using the screen: they cannot tell
   what it does, it costs extra steps, it contradicts an existing pattern, or the copy is false in
   some state. A matter of taste is not enough. Do not quietly build what you think is confusing,
   and do not quietly build your own design instead.
5. **Leave evidence.** Add a short "UX check" to the final message and the PR description, in
   this shape, one line each:
   - **User and task:** who, doing what.
   - **States opened:** the ones you used in the app, and any you only read from the code.
   - **Changed:** what you fixed because of the pass.
   - **Flagged:** what you left for the user, with your recommendation.
   - **Not checked:** what you could not open, and why.

   Attach the screenshots where the project's PR conventions say. When you find a defect a render
   test can pin cheaply, add one.

## What this catches (a real sequence)

In a scheduling app, a request to bring Accept back into a "View in Calendar" modal went through
four misses, each found only after a person looked at the screen, and a fifth turned up the first
time this review was run on it:

1. The submit button always said "Reschedule", though picking a requested time accepts it (the
   action says what it does).
2. The "Reschedule without confirmation" checkbox stayed visible next to Accept, and a tick left
   from before still reached the server (only what applies, and hidden must not affect).
3. The notes box said "Add a note for this reschedule..." under a label that already said Notes
   (every line earns its place).
4. The heading still read "Reschedule Details" over an Accept button (copy true in every state).
5. Dragging the time off the requested one flipped Accept to Reschedule and showed a checkbox, with
   nothing but the button label to say so (a change the user causes is visible where they look).

All five are in the checklist above. This review is that look, done before the user has to.

## Do not

- Call the UX checked from the code or the diff alone. Report what you read, and mark it not
  checked in the running app.
- Widen the task into a redesign. Fix what the request touches; list the rest for the user, and
  keep the change as small as the project's PR rules ask.
- Pile on. Three concerns that matter beat ten that do not.
- Ask the user a UX question the existing screens already answer.
- Re-open a decision after they have answered it.
