# Reply templates

Replies go into the review thread. They are short, specific and polite, and carry no footer, signature or tool name.
- **Language:** write in the reviewer's language; if unsure, use English.
- **`<commit>`:** a placeholder, filled in at step 7 as `[<short sha> <subject>](<commit url>)`.

## Fix

**Standard:**

```markdown
- <commit>

<one or two sentences: what changed and why>
```

**Several files:**

```markdown
- <commit>

<what changed>

Files: `<path 1>`, `<path 2>`
```

**Same change as another thread:**

```markdown
- <commit>

Same change as the comment on `<path>:<line>`: <one sentence>.
```

**Fixed differently than suggested:**

```markdown
- <commit>

I went with <approach> instead of <their suggestion>, because <reason>. Happy to switch if you prefer the original.
```

**Partly fixed:**

```markdown
- <commit>

This covers <part>. <Other part> is left out of this PR because <reason>.
```

## No change

**Already done:**

```markdown
No change needed: this is already handled in `<path>:<line>` (<how>).
```

**By design:**

```markdown
No change: this is intentional. <reason, with a code reference>
```

**Out of scope:**

```markdown
Not in this PR: it is outside this PR's scope (<what the PR covers>). Worth a follow-up.
```

Create or link an issue only when the user asks for one, and never claim that one exists.

**Misunderstanding:**

```markdown
No change needed: <what the code actually does>, see `<path>:<line>`.
```

## Disagree

Use one of these only after the user approved it in the dialog.

**General:**

```markdown
Thanks. I'd keep the current approach here:

- <reason 1, with a code reference>
- <reason 2>

Happy to change it if I'm missing something.
```

**Would introduce a bug:**

```markdown
I think this change would <bug>: <evidence, `<path>:<line>`>. The current code handles it by <how>. Let me know if you see a case I'm missing.
```

## Ask reviewer

```markdown
Before I change this, could you clarify <question>? I read it as <interpretation A>; if you meant <B>, the fix would be different.
```

## Tone

- Say what changed or why not, with a file and line.
- Thank the reviewer once at most. Skip it in a one-line fix reply.
- When disagreeing, give evidence and leave room for an answer. Never write "that's wrong".
- Don't over-explain a simple fix.
