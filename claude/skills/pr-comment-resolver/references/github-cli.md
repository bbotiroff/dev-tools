# GitHub CLI commands for pr-comment-resolver

The fetch query and the `-F body=@file` handling were checked against the GitHub API on 2026-11-22, using read-only calls.

`$PR` is the PR URL or number from the arguments. Leave it empty to use the current branch's PR.

## Preflight

```bash
gh auth status
gh pr view $PR --json number,title,url,headRefName,headRefOid,baseRefName,author,state
git branch --show-current
git rev-parse HEAD
git status --short
```

- **Owner and repo:** take them from `url` (`https://github.com/<owner>/<repo>/pull/<n>`).
- **Local ahead of the PR head?** `git merge-base --is-ancestor <headRefOid> HEAD` exits 0 when the PR head is an ancestor of `HEAD`, meaning local is ahead with unpushed commits.
- **Any other exit code** (including "not a valid commit", when the PR head isn't fetched locally) means behind or diverged. Stop and ask the user to update the branch. Don't run `git fetch` yourself.

## Fetch every unresolved thread

`--paginate` follows `$endCursor` until `hasNextPage` is false. The `--jq` filter prints one JSON object per unresolved thread.

```bash
gh api graphql --paginate \
  -f owner="$OWNER" -f repo="$REPO" -F number="$NUMBER" \
  -f query='
query($owner: String!, $repo: String!, $number: Int!, $endCursor: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      reviewThreads(first: 50, after: $endCursor) {
        pageInfo { hasNextPage endCursor }
        nodes {
          id isResolved isOutdated path line startLine originalLine originalStartLine subjectType
          comments(first: 50) {
            totalCount
            nodes { id url createdAt body diffHunk author { __typename login } }
          }
        }
      }
    }
  }
}' --jq '.data.repository.pullRequest.reviewThreads.nodes[] | select(.isResolved | not)'
```

- `line` and `startLine` are null on outdated threads. Use `originalLine` and `originalStartLine`.
- `startLine` equals `line` for a one-line comment.
- `diffHunk` ends at the commented line and can run to hundreds of lines. Show only its last 6.
- If `comments.totalCount` is over 50, say so in the card ("thread has N comments, showing 50").
- **Bot or human:** `author.__typename == "Bot"` means a bot (GitHub Apps such as Copilot, CodeRabbit or Claude). Anything else counts as a person. Don't look up profiles.

## Reply in a thread

First write the body to a file. Use the file-writing tool, or a quoted heredoc so the shell expands nothing:

```bash
body_file=$(mktemp "${TMPDIR:-/tmp}/prcr-reply.XXXXXX")
cat > "$body_file" <<'EOF'
- [a1b2c3f fix(auth): return null when there is no session](https://github.com/acme/shop/commit/a1b2c3f...)

Anonymous requests on `/public/*` skip the session middleware, so `getUserId` now returns `null` instead of throwing.
EOF
```

Then post it. `-F body=@file` sends the file's contents as one literal string: `$(...)`, backticks and quotes arrive unchanged.

```bash
gh api graphql \
  -f threadId="$THREAD_ID" -F body=@"$body_file" \
  -f query='
mutation($threadId: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: {pullRequestReviewThreadId: $threadId, body: $body}) {
    comment { id url }
  }
}'
rm -f "$body_file"
```

## Resolve a thread

This is only for threads the user chose to resolve (SKILL.md rule 4).

```bash
gh api graphql -f threadId="$THREAD_ID" -f query='
mutation($threadId: ID!) {
  resolveReviewThread(input: {threadId: $threadId}) { thread { id isResolved } }
}'
```

## After the user commits: match and check

```bash
git log --format='%H %s' "$START"..HEAD                 # the user's new commits
git log --format='%H %s' "$START"..HEAD -- <files>      # the commit that touched a thread's files
gh pr view $PR --json commits --jq '.commits[].oid'     # what GitHub has; every matched sha must be here
```

Commit link: `https://github.com/<owner>/<repo>/commit/<sha>`.

## Errors

| Error | What to do |
|-------|------------|
| `gh auth status` fails, or 401 | Stop and ask the user to run `gh auth login` |
| 404 or "Could not resolve to a node" on a thread | Fetch again. The thread may be gone. |
| Reply mutation fails | Retry once. If it fails again, don't resolve the thread, and print the reply text for the user. |
| Thread already resolved | Skip it and say so in the summary |
