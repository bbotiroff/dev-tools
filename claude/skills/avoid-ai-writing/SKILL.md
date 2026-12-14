---
name: avoid-ai-writing
description: "Use when writing or editing text that people will read: commit messages, pull request descriptions, READMEs and docs, release notes, changelogs, blog posts, About pages, bios, emails, Slack, issue or review replies, reports and UI copy. Also use when someone asks to make text sound more human, less like AI, more professional or more engaging, or to check whether text reads as AI-written. Use it even when nobody mentions AI."
---

# Writing that doesn't read as machine-made

A language model fills each gap with the likeliest words. Where the facts run out, it writes what would be true of any product, team or change, and it keeps going until it reaches the length it was asked for. Readers notice that sameness long before they notice any single word. Wikipedia's editors, who have catalogued AI text since 2023, call it regression to the mean. So the fix is nearly always more facts or fewer sentences, and almost never different words.

## 1. Collect the facts first

Before writing, read what the person pointed you to and the repository you're working in: the diff, the code, the notes, the issue, `git log`. Most good specifics are already there. Note which facts came from the person and which you found or worked out yourself.

What you read or were told can go on the page. Something you only worked out, such as what the person did or didn't do, goes in your reply as a question for them to confirm.

## 2. Stop where the facts stop

When the facts run out before the length asked for, end the text there. Your reply then has three parts:

1. The length, and that the text stops where the facts do.
2. The facts that would fill the rest, as questions the person can answer in a line: what the thing does step by step, who uses it, one number or result, how to reach them.
3. One sentence offering the full length now, filled out with lines that would be true of anyone in their field, and saying that those lines will read like everyone else's. The text you saved stays as it is.

The length is then their call, made with the facts in hand.

The sentences that would have filled the gap are the ones readers spot: a scene from a typical customer's day, a benefit any competitor could claim, a promise nobody made, the story behind a name nobody checked, a slogan such as "Simple. Fast. Reliable." A note in your reply doesn't take them off the page, so leave them out of the text.

## 3. Commit messages and PR descriptions: match the repo's scale

Run `git log -10 --format='%s%n%b'` and count the lines in the recent bodies. Keep the commit body within that range: why the change exists, and what the diff doesn't show (a constraint, a trade-off, what isn't included). The diff already lists every function, flag and command.

Run `git status` as well. When the change needs files that aren't part of it, the PR description says so right after its opening sentences, and the commit body ends by naming them.

A PR description opens with two or three sentences on what changed and why. Then what the reviewer must know: decisions, risks (what the change exposes, and what it can delete or overwrite), anything missing from the change, and the tests run with their results and what no test covers. A reviewer should finish it in two minutes. Mention what stayed the same only when the diff would make a reader think it changed.

## 4. Format for where the text will live

- Bold marks a term a skimmer must find, such as a breaking change, once or twice a page. A list item starts with its content: "Quitting keeps logins", not "**Quitting:** keeps logins". When items need labels, use headings or a table.
- Commit messages, emails, Slack and terminal output are plain text: no Markdown bold or headings. Git drops a commit message line that starts with # as a comment.
- Headings go in text long enough that readers jump around, in sentence case.
- End at the last new point. A summary, a lesson or an outlook repeats what the reader just read.

## 5. Editing someone's text

Keep every fact and the author's voice. Take out claims nothing supports (unnamed experts, praise, "a pivotal role"), and list them in your reply with the reason, so the author can put one back with a source. Fix the claim, not the word: a synonym for "pivotal" is the same empty claim. "Professional" means accurate and consistent, "engaging" means concrete, such as a real example or a number, and neither means more adjectives.

## 6. Check before you hand it over

1. Run `python3 <this skill's folder>/scripts/check.py FILE`, with `--plain` for commit messages, emails and chat. Reread every hit and fix it by adding the fact or cutting the sentence. The checker can't see invented facts or generic scenes, so a clean run doesn't make a text good.
2. Read it once as the reader. A sentence that would fit another product, team or change unchanged gets made specific or cut.
3. In your reply, list what you added beyond what the person gave you, and anything you couldn't confirm.

## Asked whether a text reads as AI-written

Run the checker, then read `references/tells.md` (the full catalogue, with the model era of each sign and the signs Wikipedia calls unreliable). Quote the sentences that carry signs and give a fix for each. Signs are evidence, not proof: people write all of them too.

## Example

Asked for a 150-word speaker bio from "Aigerim Nurlanova (she/her), backend developer, 8 years, Go and Python, payment systems at a fintech in Almaty":

> Aigerim Nurlanova is a backend developer at a fintech company in Almaty, where she builds payment systems in Go and Python. She has been writing backend software for eight years.

The reply: "That's 30 words, because that's all I know. To reach 150: what's the talk about? One system or result you're proud of? Where can people find you online? If you need 150 words today, I can fill it out with lines that would fit any backend developer, but they'll read like every other bio." The bio doesn't add "passionate about scalable systems" or a hobby, because none of that came from her.
