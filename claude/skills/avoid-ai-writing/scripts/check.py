#!/usr/bin/env python3
"""Flag the patterns that make prose read as written by a chatbot.

Usage:
  python3 check.py FILE [FILE ...]   check Markdown or plain-text files
  python3 check.py -                 check text read from stdin

Options:
  --plain   the text ends up as plain text (a commit message, an email, a chat
            message), so any Markdown in it is flagged too
  --json    print the results as JSON
  --quiet   print only the summary line of each file

Every hit is a reason to reread a sentence, not proof: people write some of
these too. Fix the claim, not the word: put the fact in, or cut the sentence.
The patterns come from Wikipedia's "Signs of AI writing" (revision 1390786860,
10 December 2026), and references/tells.md in this skill explains each one.
Exit status: 0, or 2 when a file can't be read.
"""
import bisect
import json
import re
import statistics
import sys

STRONG, MEDIUM, WEAK = "strong", "medium", "weak"
WEIGHT = {STRONG: 3, MEDIUM: 2, WEAK: 1}


def words(pattern):
    """A phrase pattern whose spaces match any run of whitespace, line breaks included."""
    return pattern.replace(" ", r"\s+")


def alternatives(*phrases):
    return r"\b(?:" + "|".join(words(p) for p in phrases) + r")\b"


# (category, severity, pattern, flags). Order matters: when two hits overlap,
# the earlier rule keeps the text.
RULES = [
    ("leaked chatbot markup", STRONG,
     r"oaicite|contentReference\[|oai_citation|turn\d+search\d+|attributableIndex|grok_card"
     r"|grok_render_citation_card_json|\[cite:\s*\d|\[span_\d+\]\((?:start|end)_span\)|【\d+†"
     r"|\[attached_file:\d+\]|\[web:\d+\]|:::writing|utm_source=(?:chatgpt\.com|openai|copilot\.com)"
     r"|referrer=grok\.com", 0),
    ("placeholder left in", STRONG,
     r"\[(?:insert|your|add|enter|placeholder|company|name|date|link|source)\b[^\]\n]{0,60}\]"
     r"|\bINSERT_[A-Z_]+\b|\b(?:19|20)\d\d-(?:xx|XX)-(?:xx|XX)\b|\blorem ipsum\b|\bexample\.com/\S+", re.I),
    ("chat reply left in", STRONG,
     alternatives("i hope this helps", "hope this helps", "you're absolutely right", "you are absolutely right",
                  "great question", "is there anything else", "happy to help", "more detailed breakdown",
                  "as requested")
     + r"|^\s*(?:certainly|of course|absolutely)!"
     + r"|\bwould you like (?:me to|a|to)\b|\blet me know (?:if|whether|how|what)\b|\bfeel free to\b"
     + r"|\bhere(?:'s| is) (?:a|an|the|your) (?:revised|updated|rewritten|polished|draft|summary|breakdown|version|template|overview)\b"
     + r"|\bbelow is (?:a|an|the) (?:detailed |brief |quick )?(?:overview|summary|breakdown|draft)\b"
     + r"|\b(?:check|verify|confirm)\b[^.\n]{0,40}\bbefore (?:publishing|submitting|publication)\b", re.I | re.M),
    ("knowledge cutoff or refusal", STRONG,
     alternatives("as of my last knowledge update", "as of my last training update", "as of my knowledge cutoff",
                  "up to my last training update", "as an ai language model", "as an ai model",
                  "as a large language model")
     + r"|\bi (?:cannot|can't|am unable to) (?:provide|offer|browse|access)\b", re.I),

    ("significance and legacy", MEDIUM,
     alternatives("stands as a", "stand as a", "serves as a reminder", "is a testament", "a testament to",
                  "is a reminder", "underscores its importance", "underscores the importance",
                  "highlights its importance", "highlights the importance", "highlights the significance",
                  "underscores the significance", "reflects broader", "reflecting broader", "setting the stage for",
                  "sets the stage for", "marking a", "marks a significant", "marks a shift", "represents a shift",
                  "represented a significant shift", "key turning point", "turning point", "evolving landscape",
                  "ever-evolving", "focal point", "indelible mark", "deeply rooted", "forms part of the wider",
                  "part of a broader", "broader movement", "broader trend", "enduring legacy", "lasting legacy",
                  "lasting impact", "rich history", "rich heritage", "rich tradition", "rich cultural")
     + r"|\b(?:a|an|the) (?:crucial|pivotal|vital|significant|key|central|important) (?:role|moment|part)\b"
     + r"|\bplays? (?:a|an) (?:\w+ )?(?:role)\b"
     + r"|\bsymboliz(?:es|ing|ed) (?:its|the|their) (?:ongoing|enduring|lasting)\b"
     + r"|\bha(?:s|ve) (?:shaped|sparked|fueled|fuelled|influenced) (?:the )?(?:conversations?|discussions?|debates?)\b",
     re.I),
    ("notability and coverage talk", MEDIUM,
     alternatives("independent coverage", "media coverage", "trade publications", "media outlets",
                  "maintains an active", "active social media presence", "strong digital presence",
                  "social media presence", "online presence", "digital presence", "is listed in",
                  "has been featured in", "has been profiled in", "has been cited in", "was identified by")
     + r"|\b(?:local|regional|national|international) (?:media|press|outlets)\b"
     + r"|\b(?:databases|records|listings|filings|registries|directories) (?:identify|list|describe|show)\b",
     re.I),
    ("tacked-on -ing comment", MEDIUM,
     r",\s+(?:highlighting|underscoring|emphasizing|emphasising|ensuring|reflecting|symbolizing|symbolising"
     r"|contributing to|cultivating|fostering|encompassing|enhancing|showcasing|demonstrating"
     r"|signaling|signalling|solidifying|reinforcing|cementing|paving the way|marking)\b", re.I),
    ("vague or inflated attribution", MEDIUM,
     r"\b(?:experts|observers|critics|scholars|analysts|commentators|historians|researchers|industry (?:reports|observers|experts))"
     r"\s+(?:say|says|argue|note|noted|suggest|believe|agree|have (?:noted|cited|argued|praised|observed))\b"
     r"|\bobservers have\b|\bsome (?:critics|experts|observers|scholars|people) (?:argue|say|believe|note)\b"
     r"|\b(?:many|several|various|numerous) (?:sources|publications|reviewers|scholars|experts|critics|observers|commentators)\b"
     r"|\bstudies (?:show|suggest|have shown|indicate)\b|\bresearch (?:shows|suggests|indicates)\b", re.I),
    ("negative parallelism", MEDIUM,
     r"\bnot (?:just|only|merely|simply)\b[^.!?\n]{1,80}?\bbut\b"
     r"|\b(?:it|this|that)(?:'s| is| was) not (?:about |just |only )?[^.!?,;\n]{1,50}?[,;—–]\s*(?:it|this|that)(?:'s| is| was)\b"
     r"|\b(?:isn't|is not|wasn't|was not) (?:just|only|merely|simply|about)\b[^.!?\n]{1,60}?(?:[,;—–]\s*(?:it|this|that)(?:'s| is| was)|\bbut\b)"
     r"|\bno [^,.\n]{1,25}, no [^,.\n]{1,25}, just\b|\bless (?:about|a matter of) [^.!?\n]{1,50}? (?:and )?more (?:about|a matter of)\b",
     re.I),
    ("hedging disclaimer", MEDIUM,
     alternatives("it's important to note", "it is important to note", "it's worth noting", "it is worth noting",
                  "worth noting that", "it's important to remember", "it is important to remember",
                  "it is crucial to", "it's crucial to", "it is essential to note", "important to differentiate",
                  "based on available information", "based on the available information",
                  "should not be confused with", "maintains a low profile", "keeps personal details private",
                  "in the provided sources", "in the available sources", "in the provided search results",
                  "in readily available sources", "while specific details", "while specific information",
                  "while details")
     + r"|\bshould be (?:treated|presented|understood|viewed|regarded|read|seen) as\b[^.!?\n]{0,80}?\brather than\b"
     + r"|\b(?:does|do|did) not (?:by itself |alone |on its own |necessarily )?establish\b"
     + r"|\bnot (?:widely|extensively|publicly|well) (?:available|documented|disclosed|known|reported)\b"
     + r"|\b(?:details|information) (?:is|are|remain|remains) (?:limited|scarce|sparse)\b", re.I),
    ("formula ending", MEDIUM,
     r"\bdespite (?:its|their|these|this|the|his|her)\b[^.!?\n]{0,60}?\b(?:faces|faced|face|challenges)\b"
     r"|\bfaces (?:several|many|numerous|significant|a number of|ongoing) challenges\b"
     r"|\bfuture (?:outlook|prospects|directions)\b|\blooking ahead\b|\bdespite these challenges\b"
     r"|\bpoised (?:to|for)\b|\bpaves? the way\b|\bremains to be seen\b", re.I),
    ("summary that repeats", MEDIUM,
     r"(?:^|(?<=[.!?]\s)|(?<=[.!?]\n))\s*(?:in summary|in conclusion|to summarize|to sum up|overall|in essence|in short|ultimately),",
     re.I | re.M),
    ("process and compliance talk", MEDIUM,
     r"\b(?:ensur(?:e|es|ed|ing)|maintain(?:s|ed|ing)?|preserv(?:e|es|ed|ing)) (?:that )?(?:the )?(?:existing |overall |full )?"
     r"(?:functionality|behaviou?r|compatibility|backward compatibility|consistency|integrity|stability)\b"
     r"|\b(?:improv|enhanc)(?:e|es|ed|ing) (?:the )?(?:overall )?(?:readability|maintainability|clarity|robustness"
     r"|user experience|code quality|reliability|developer experience)\b"
     r"|\bwithout (?:changing|altering|affecting|breaking|modifying) (?:any )?(?:the )?(?:existing )?(?:functionality|behaviou?r|code|logic|api)\b"
     r"|\bbest practices\b|\bcomprehensive (?:tests?|test suite|test coverage|coverage|documentation|overview|guide|solution)\b"
     r"|\bin (?:line|compliance|accordance) with\b|\badher(?:e|es|ed|ing) to\b|\bstreamlin(?:e|es|ed|ing)\b"
     r"|\b(?:refined|enriched)\b", re.I),
    ("AI vocabulary", MEDIUM,
     r"(?:^|(?<=[.!?]\s)|(?<=[-*]\s))Additionally\b"
     r"|\b(?:boasts?|boasting|bolster(?:s|ed|ing)?|crucial|deep dive|delv(?:e|es|ed|ing)|emphasizing|enduring"
     r"|enhanc(?:e|es|ed|ing|ement)|foster(?:s|ed|ing)?|garner(?:s|ed|ing)?|highlighting|interplay|intricate|intricacies"
     r"|meticulous(?:ly)?|pivotal|robust(?:ly|ness)?|showcas(?:e|es|ed|ing)|tapestry|testament|underscor(?:e|es|ed|ing)"
     r"|valuable|vibrant|align(?:s|ed)? with|resonat(?:e|es|ed|ing) with|valuable insights?|landscape)\b",
     re.M | re.I),

    ("plain is/has avoided", WEAK,
     r"\b(?:serves|served|serving|stands|stood|functions|functioned|operates|operated|acts|acted) as (?:a|an|the|one)\b"
     r"|\bboasts? (?:a|an|the|over|more than|\d)|\brefers to\b|\bholds the distinction\b|\bventured into\b", re.I),
    ("vague connection", WEAK,
     alternatives("associated with", "connected with", "connected to", "in connection with", "in association with"),
     re.I),
    ("promotional tone", WEAK,
     alternatives("nestled", "in the heart of", "groundbreaking", "renowned", "diverse array", "natural beauty",
                  "commitment to", "exemplifies", "exemplify", "profound", "breathtaking", "world-class",
                  "state-of-the-art", "cutting-edge", "unparalleled", "seamless", "seamlessly"), re.I),
    ("newer-model words (the page calls this list unreliable)", WEAK,
     alternatives("leverage", "leverages", "leveraged", "leveraging", "multifaceted", "dependable", "quietly",
                  "universally", "echoed", "prioritize", "prioritizes"), re.I),
    ("says what stayed the same", WEAK,
     r"\b(?:work|works|worked|behave|behaves|behaved|function|functions) (?:exactly )?(?:as|like) (?:before|they did|it did)\b"
     r"|\b(?:existing|current) (?:behaviou?r|functionality) (?:is|stays|remains) (?:unchanged|the same|intact)\b", re.I),
    ("weasel phrase", WEAK,
     r"\bit is (?:widely|generally|often|commonly) (?:believed|accepted|regarded|considered|recognized|recognised|acknowledged)\b"
     r"|\bwidely (?:regarded|recognized|recognised|considered|acclaimed|praised)\b", re.I),
    ("rather than", WEAK, r"\brather than\b", re.I),
]

COMPILED = [(c, s, re.compile(p, f)) for c, s, p, f in RULES]
ARTIFACT_RULES = {"leaked chatbot markup"}

MINOR = set("a an and as at but by for from in into nor of on or per so the to up via vs with over".split())
EMOJI = re.compile("[\U0001F300-\U0001FAFF☀-➿⭐⭕✅❌❎❓-❗]")
HEADING = re.compile(r"^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$")
BULLET = re.compile(r"^\s*(?:[-*+•]|\d+[.)])\s+")
LABEL_BULLET = re.compile(r"^\s*(?:[-*+•]|\d+[.)])\s+(?:\*\*[^*\n]{1,70}?\*\*\s*[:：—–-]|\*\*[^*\n]{1,70}?[:.]\*\*)")
BOLD = re.compile(r"\*\*[^*\n]+?\*\*|__[^_\n]+?__")
RULE_LINE = re.compile(r"^\s*(?:-{3,}|\*{3,}|_{3,})\s*$")
WORD = re.compile(r"[A-Za-z0-9][A-Za-z0-9'’-]*")


def strip_code(text):
    """Blank out front matter, fenced code and inline code, keeping line numbers and columns."""
    lines = text.split("\n")
    if lines and lines[0].strip() == "---":
        for j in range(1, min(len(lines), 300)):
            if lines[j].strip() == "---":
                for k in range(j + 1):
                    lines[k] = " " * len(lines[k])
                break
    out, fence = [], None
    for line in lines:
        m = re.match(r"^\s*(`{3,}|~{3,})", line)
        if m:
            if fence is None:
                fence = m.group(1)[0]
            elif m.group(1)[0] == fence:
                fence = None
            out.append(" " * len(line))
            continue
        if fence is not None:
            out.append(" " * len(line))
            continue
        out.append(re.sub(r"`[^`\n]*`", lambda m: " " * len(m.group(0)), line))
    return "\n".join(out)


def blank_urls(text):
    return re.sub(r"https?://\S+|www\.\S+", lambda m: " " * len(m.group(0)), text)


def line_of(starts, offset):
    return bisect.bisect_right(starts, offset)


def sentences_of(text):
    """Prose sentences: headings, list items and table rows left out."""
    paras, current = [], []
    for line in text.split("\n"):
        if not line.strip() or HEADING.match(line) or BULLET.match(line) or line.lstrip().startswith(("|", ">")):
            if current:
                paras.append(" ".join(current))
                current = []
            continue
        current.append(line.strip())
    if current:
        paras.append(" ".join(current))
    found = []
    for p in paras:
        for s in re.split(r"(?<=[.!?])\s+(?=[\"'“(\[]?[A-Z0-9])", p):
            n = len(WORD.findall(s))
            if n >= 2:
                found.append(n)
    return found


def check(text, plain=False):
    prose = strip_code(text)
    no_urls = blank_urls(prose)
    starts = [0] + [i + 1 for i, ch in enumerate(text) if ch == "\n"]
    total_words = len(WORD.findall(no_urls))
    hits, taken = [], []

    def add(severity, category, line, snippet):
        hits.append({"severity": severity, "category": category, "line": line, "text": snippet})

    for category, severity, rx in COMPILED:
        source = prose if category in ARTIFACT_RULES else no_urls
        for m in rx.finditer(source):
            a, b = m.span()
            if a == b or any(a < y and x < b for x, y in taken):
                continue
            taken.append((a, b))
            add(severity, category, line_of(starts, a), re.sub(r"\s+", " ", m.group(0)).strip())

    lines = no_urls.split("\n")
    label_lines, bold_count, rules_seen, prev_heading = [], 0, [], None
    for i, line in enumerate(lines, 1):
        h = HEADING.match(line)
        if h:
            title = h.group(2)
            ws = [w for w in re.findall(r"[A-Za-z][A-Za-z'’-]*", title)]
            content = [w for w in ws[1:] if w.lower() not in MINOR and not w.isupper()]
            if len(content) >= 2 and sum(w[0].isupper() for w in content) >= 0.75 * len(content):
                add(WEAK, "Title Case heading (fine if the document already uses it)", i, title)
            if EMOJI.match(title):
                add(MEDIUM, "emoji in a heading", i, title)
            if re.search(r"\b(?:awards and recognition|legacy and impact|challenges and (?:legacy|future|opportunities)"
                         r"|future outlook|future prospects|conclusion|final thoughts|wrapping up|key takeaways?"
                         r"|lessons learned|the bottom line)\b|^what (?:i|we) (?:took|learned)\b", title, re.I):
                add(MEDIUM, "formula heading", i, title)
            if prev_heading is not None and len(h.group(1)) > prev_heading:
                add(WEAK, "heading with only a heading under it", i, title)
            prev_heading = len(h.group(1))
            continue
        if line.strip():
            prev_heading = None
        if LABEL_BULLET.match(line):
            label_lines.append(i)
        b = BULLET.match(line)
        if b and EMOJI.match(line[b.end():]):
            add(MEDIUM, "emoji at the start of a list item", i, line.strip()[:60])
        bold_count += len(BOLD.findall(line))
        if RULE_LINE.match(line) and not line.strip().startswith("|"):
            rules_seen.append(i)

    if len(label_lines) >= 3:
        add(MEDIUM, "bold-label list items", label_lines[0],
            f"{len(label_lines)} items start with a bold label (lines {', '.join(map(str, label_lines[:8]))})")
    if bold_count >= 4 and total_words and bold_count / total_words > 1 / 80:
        add(MEDIUM, "too much bold", None, f"{bold_count} bold spans in {total_words} words")
    if rules_seen:
        add(WEAK, "divider lines", rules_seen[0], f"{len(rules_seen)} horizontal rule(s)")

    em = no_urls.count("—")
    spaced = len(re.findall(r" — ", no_urls))
    as_dash = len(re.findall(r"\s--\s|\s–\s", no_urls))
    dashes = em + as_dash
    rate = dashes / total_words * 100 if total_words else 0
    if dashes >= 2 and rate > 0.67:
        add(MEDIUM if dashes >= 3 and rate > 1.0 else WEAK, "dashes", None,
            f"{dashes} dashes in {total_words} words ({dashes / total_words * 100:.1f} per 100 words; "
            f"{spaced} em dashes with spaces around them)")
    curly = len(re.findall("[“”‘’]", no_urls))
    if curly:
        add(WEAK, "curly quotes", None,
            f"{curly} curly quote(s) or apostrophe(s): fine in typeset documents, odd in Markdown, code, commits and wikitext")

    if plain:
        # Plain "- " lists are normal in commit bodies and emails; these are not. A line that
        # starts with # is also dropped from a commit message as a comment.
        md = re.compile(r"\*\*[^*\n]+\*\*|__[^_\n]+__|^\s{0,3}#{1,6}\s|\[[^\]\n]+\]\(\S+\)", re.M)
        for m in md.finditer(text):
            add(MEDIUM, "Markdown in plain text", line_of(starts, m.start()), m.group(0).strip()[:40])
        for m in re.finditer(r"^\s*```", text, re.M):
            add(WEAK, "code fence in plain text", line_of(starts, m.start()), m.group(0).strip())

    lengths = sentences_of(no_urls)
    if len(lengths) >= 6:
        mean = statistics.mean(lengths)
        cv = statistics.pstdev(lengths) / mean if mean else 0
        share = sum(8 <= n <= 20 for n in lengths) / len(lengths)
        if mean <= 20 and cv < 0.35 and share >= 0.8:
            add(WEAK, "even, short sentences", None,
                f"{len(lengths)} sentences averaging {mean:.0f} words with little variation (a newer-model tell)")
    if total_words >= 150 and not re.search(r"[;:()]|—|\s–\s|\s--\s", no_urls):
        add(WEAK, "only commas and periods", None,
            "no colon, semicolon, parenthesis or dash in 150+ words (the page marks this sign as unsourced)")

    counts = {s: sum(h["severity"] == s for h in hits) for s in (STRONG, MEDIUM, WEAK)}
    score = sum(WEIGHT[h["severity"]] for h in hits)
    return {"words": total_words, "counts": counts, "score": score,
            "per_100_words": round(score / total_words * 100, 2) if total_words else 0.0, "hits": hits}


def main(argv):
    args = [a for a in argv if not a.startswith("--")]
    opts = {a for a in argv if a.startswith("--")}
    unknown = opts - {"--plain", "--json", "--quiet", "--help"}
    if "--help" in opts or not args or unknown:
        print(__doc__.strip())
        return 0 if "--help" in opts else 2
    results, status = [], 0
    for path in args:
        try:
            text = sys.stdin.read() if path == "-" else open(path, encoding="utf-8").read()
        except OSError as e:
            print(f"{path}: can't read it ({e.strerror})", file=sys.stderr)
            status = 2
            continue
        r = check(text, plain="--plain" in opts)
        r["file"] = "stdin" if path == "-" else path
        results.append(r)
    if "--json" in opts:
        print(json.dumps(results if len(results) != 1 else results[0], ensure_ascii=False, indent=1))
        return status
    order = {STRONG: 0, MEDIUM: 1, WEAK: 2}
    for r in results:
        c = r["counts"]
        print(f"{r['file']}: {r['words']} words, {len(r['hits'])} hits "
              f"({c[STRONG]} strong, {c[MEDIUM]} medium, {c[WEAK]} weak)")
        if "--quiet" in opts:
            continue
        for h in sorted(r["hits"], key=lambda h: (order[h["severity"]], h["line"] or 0)):
            where = f"line {h['line']}" if h["line"] else "whole text"
            print(f"  {h['severity']:<6}  {h['category']}, {where}: {h['text']}")
    if results and "--quiet" not in opts and any(r["hits"] for r in results):
        print("Each hit is a reason to reread the sentence, not proof. Put the fact in or cut the sentence;"
              " a synonym leaves the problem where it was.")
    return status


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
