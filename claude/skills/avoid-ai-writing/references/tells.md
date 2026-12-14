# Signs of AI writing: the catalogue

Adapted from Wikipedia's "Signs of AI writing" (WikiProject AI Cleanup), revision 1390786860 of 10 December 2026, and its Style and Markup subpages: <https://en.wikipedia.org/w/index.php?title=Wikipedia:Signs_of_AI_writing&oldid=1390786860>. Wikipedia text is available under CC BY-SA 4.0; this file adapts it and is shared under the same licence.

Use it after drafting, as a checklist. A sign is a reason to reread a sentence, not proof that a machine wrote it: people write every one of these too. The page itself says the signs point at deeper problems (claims with nothing behind them, sources that are missing or invented) and are not the problems themselves. Fix the deeper problem. Swapping a word for its synonym hides the sign and keeps the problem.

Sections: 1 Claims · 2 Wording · 3 Formatting · 4 Chat left in the text · 5 Sources · 6 Commits, PRs and changelogs · 7 Comments and replies · 8 Older models · 9 Wikipedia only · 10 Signs of human writing · 11 Unreliable signs · 12 Dates and models

## 1. Claims that say little

A language model picks the likeliest next words, so it drifts toward statements that would fit any subject, and its training rewards a positive, important-sounding tone. The specific fact ("built the first train coupler") turns into a generic one ("a revolutionary titan of industry"): louder and blurrier at once.

**Inflated significance and legacy.** "stands as a testament to", "plays a pivotal/crucial/vital role", "marks a significant shift", "a key turning point", "reflects broader trends", "setting the stage for", "evolving landscape", "indelible mark", "deeply rooted", "enduring legacy". It appears even for dull facts (where a name comes from, a population figure), sometimes right after admitting the subject is minor. For animals and plants it becomes links to "the broader ecosystem" and conservation efforts that may not exist. A variant claims the subject "has shaped conversations/discussions/debates" about other topics.
Instead: say what the thing did and what followed, with the number or the name, or cut the sentence.

**Proving importance by describing the coverage.** "received independent coverage", "featured in regional media outlets", "profiled in trade publications"; in 2026 models, "records/databases/filings identify X as..."; "maintains an active social media presence".
Instead: say what the sources say about the subject. If all you know is that a database lists it, say what it lists, or leave it out.

**Shallow analysis tacked onto a sentence.** A clause ending in -ing after the fact: "..., highlighting its importance", "..., reflecting the city's commitment to", "..., contributing to", "..., fostering", "..., underscoring", "..., showcasing". Newer chatbots pin these on a named source that never said anything like it ("Roger Ebert highlighted the lasting influence").
Instead: end the sentence at the fact. If the analysis matters, give it its own sentence and its source.

**Vague connections.** "associated with", "connected to", "in connection with" where the real relation is known: "was associated with leadership of ExampleCorp" for "was CEO of ExampleCorp".
Instead: the relation itself: was CEO of, taught, wrote, founded, maintains.

**Vague or inflated attribution.** "Experts argue", "Observers have cited", "Industry reports suggest", "Some critics argue", "several sources" when one is cited, "such as" before a list that is in fact complete.
Instead: name the person or the publication, count the sources that exist, or state the view as yours.

**Formula endings.** A "Challenges" section that opens "Despite its [praise], X faces several challenges..." and closes upbeat or with guesses about the future; "Future outlook", "Future prospects", "poised to", "paves the way", "the future looks bright".
Instead: if a problem is real and sourced, state it where it belongs. End where the content ends.

**"X and Y" headings,** above all "Awards and recognition" (also "Legacy and impact", "Challenges and legacy").
Instead: name the heading for what the section holds ("Awards"), or skip the section when there's one item.

## 2. Wording

**AI vocabulary.** Words chatbots use far more than people do. Where one appears, others usually follow. By era:
- 2023 to mid-2024 (GPT-4): Additionally (opening a sentence), boasts, bolstered, crucial, delve, emphasizing, enduring, garner, intricate/intricacies, interplay, key, landscape (abstract), meticulously, pivotal, underscore, tapestry, testament, valuable, vibrant.
- Mid-2024 to mid-2025 (GPT-4o): align with, bolstered, crucial, emphasizing, enhance, enduring, fostering, highlighting, pivotal, showcasing, underscore, vibrant.
- Mid-2025 to mid-2026 (GPT-5): emphasizing, enhance, highlighting, showcasing, plus the coverage phrases in section 1.
- Mid-2026 on (GPT-6; the page tags this list as possibly unreliable): challenge, clearer, dependable, echoed, foster, leverage, matters, multifaceted, practical, prioritize, quietly, steady, universally, with short sentences of 8 to 20 words and few marks besides commas and periods.
- Grok: words that sound scientific (causal, empirical, correlate), and underscore.
- Also on the page's watch list: deep dive, robust, valuable insights, resonate with.

Take the list literally: the listed word is the sign, not its synonyms. Check the sense too: "underscore" can be the _ character, "landscape" a real view, "key" an API key.
Instead: say the plain thing. Usually the sentence around the word is the problem (section 1), and fixing the claim removes the word.

**Avoiding plain "is", "are" and "has".** "serves as", "stands as", "functions as", "marks", "represents"; "boasts", "features", "offers" meaning "has"; "ventured into politics as a candidate" for "was a candidate"; "holds the distinction of being the first" for "was the first"; an opening sentence saying "X refers to..." when the text is about X, not the word.
Instead: is, are, was, has.

**Negative parallelisms.** "not just X, but also Y"; "It's not X, it's Y"; "no X, no Y, just Z"; and, common in recent output, "Y rather than X". They correct a misunderstanding nobody had.
Instead: say Y.

**Groups of three.** "fast, flexible, and reliable"; "the people, the culture, and the history". Three items make a shallow point look thorough. The pattern stands out most where nobody would bother, such as a commit message.
Instead: the one or two items that are true and matter.

**Elegant variation.** A new name for the same thing in each sentence, to avoid repeating a word (older models had a penalty for repeats): "the library... the institution... the facility". Some writers are taught this at school too.
Instead: one name per thing, repeated as often as needed.

**Openings that treat a list or broad topic as a proper noun.** "The List of X is a comprehensive compilation of..."
Instead: start with the subject itself.

## 3. Formatting

- Title Case in headings where the document uses sentence case. Wikipedia and most documentation use sentence case; some READMEs use Title Case. Match the document.
- Bold scattered through prose, or Markdown asterisks where Markdown doesn't render.
- List items that each open with a bold label and a colon ("**Speed:** ..."), sometimes with bullets typed as •, – or emoji.
- Wrong heading levels: the title repeated as a level-1 heading, several level-1 headings, a skipped level, a heading with nothing under it but more headings.
- Emoji at the start of headings or list items.
- Small, bare tables that would read better as a sentence.
- Divider lines (---) between sections.
- Curly quotes and apostrophes in Markdown, code, commits or wikitext.

Instead: follow the conventions of the place the text will live. Prose for reasoning, a list only for items that are truly parallel, headings only when the text is long enough to need them, and bold, if any, for the word or two a skimmer must not miss.

## 4. Chat left in the text

**Replies meant for the chatbot's user.** "Certainly!", "Of course!", "You're absolutely right!", "Great question", "I hope this helps", "Let me know if...", "Would you like...", "Is there anything else", "Here is a revised version", "a more detailed breakdown", advice to "verify ... before publishing", notes inside hidden comments.
Instead: deliver only the text. Put any note to the person outside it.

**Hedging disclaimers, by era.**
- Mid-2026 on: "should be treated as X rather than Y", "does not by itself establish", "should not be confused with". Rare before July 2026.
- 2024 to 2025: "not widely documented", "limited in the available sources", "based on available information", "maintains a low profile", followed by guesses about what is missing.
- 2023 to 2024: "It's important to note", "It's worth noting", "It is crucial to differentiate".

Instead: leave out what you don't know, or say once and plainly what you couldn't check. If something is worth noting, state it.

**Knowledge-cutoff lines and refusals** (older models): "as of my last knowledge update", "As an AI language model", "I cannot provide medical advice, but...".

**Templates and placeholders.** Blanks never filled in: "[Your Name]", "INSERT_SOURCE_URL", dates like "2025-xx-xx", links like example.com/source1, notes to "add images when sources are available".
Instead: the real value, or ask for it.

**Summaries that repeat.** "In summary", "In conclusion", "Overall,", and Conclusion sections restating what came before.
Instead: end with the last thing that is new.

## 5. Sources and citations

- Links that are dead and were never archived; DOIs or ISBNs that don't resolve or fail their checksum; real-looking DOIs that lead to unrelated papers.
- Book citations without page numbers or links, or with pages that don't support the claim.
- Citation code left by the chatbot: ChatGPT's "contentReference[oaicite:1]", "oai_citation", "turn0search0", "attributableIndex", "+1"; Gemini's "[cite: 1]", "[span_1](start_span)" and <mark> highlighting; Grok's "grok_card"; DeepSeek's "【85†L261-269】"; Perplexity's "[attached_file:1]" and "[web:1]"; an unidentified tool's ":::writing{variant="document" ...}".
- Tracking tags in URLs: utm_source=chatgpt.com, utm_source=openai, utm_source=copilot.com, referrer=grok.com.
- Reference markup that's broken or odd: a reference reused with the wrong syntax (sometimes after every sentence), ↩ characters around footnotes, references defined but never used, or used but never defined.

Instead: cite only what you opened and checked, link to the page itself without tracking parameters, and give page numbers for books.

## 6. Commit messages, PR descriptions and changelogs

The page's signs in Wikipedia edit summaries carry straight over:
- Assurances of following the rules: "ensured adherence to guidelines", "in line with best practices", "improved readability and maintainability", "refined", "enhanced", "streamlined".
- Saying what was preserved, retained, avoided or left alone: "while preserving existing functionality".
- Boasting about sources or tests: "added comprehensive tests", "verified against reliable sources".
- Listing every parameter, flag or template name touched, markup and all.
- Saying the change "addresses the reviewer's feedback" when that's obvious.
- In older output: first person, emoji, bullet lists, Markdown in a plain-text commit.

Instead: what changed, why, and what was tested (and what wasn't). Mention something unchanged only when a reader would otherwise assume it changed.

## 7. Comments, messages and replies

The page's signs in talk-page comments:
- A customer-service tone: "I have carefully reviewed", apologies for any inconvenience "I may have caused", "If there are specific issues, please point them out".
- A long reply split into titled sections.
- A misquoted policy, or a made-up shortcut or reference.
- A banner or callout for a passing mention.
- Asking the other person to list exactly what to fix, waving off concerns as speculation, or asking them to judge the content instead of how it was made.

Instead: answer in a few direct sentences, in your own voice.

## 8. Older-model signs (less common now)

- A promotional, travel-guide tone (2023 to 2025): "nestled", "in the heart of", "boasts a", "vibrant", "rich", "profound", "renowned", "groundbreaking", "commitment to", "natural beauty", "diverse array", "exemplifies".
- Em dashes (2022 to September 2026), often with spaces around them, where a comma, colon or parentheses would do, used to punch up a clause. A July 2026 study found that of the models then current, only Claude used more em dashes than professional writers. The newest models avoid them entirely, and the page says, with a citation-needed tag, that text with nothing but commas and periods is now a sign of its own.
- Text that stops mid-sentence (old length limits).
- Access dates on citations much older than the edit.

## 9. Wikipedia only

These matter only when the text goes into a wiki:
- Markdown in wikitext: ** for bold, # for headings, --- dividers, [text](url) links, code fences labelled "wikitext".
- Broken wikitext: the text after a colon dropped ("DEFAULTSORT:", "Category:", policies cited as just "WP"); whole articles wrapped in <nowiki>.
- Categories and templates that don't exist.
- Templates placed in advance: a draft-review template already set to "declined", maintenance tags or protection templates that don't belong.
- Notes to reviewers inside a draft arguing why it should be accepted.
- Ready-made user pages: "Welcome To My User Page!", "About Me", "Let's Connect!".
- Quick AI rewrites across many unrelated articles to raise an edit count.
- Editor-level signs: a sudden change in someone's style; habits that differ by chatbot (ChatGPT and Grok add more context, Gemini and Claude are terser); a slant toward Western sources and more errors in less-used languages.

## 10. Signs of human writing (what careful writers do)

- Simple "is" and "has": "there is a", "it has a".
- Plain words over stiff ones: wrote (not authored), moved (relocated), used (utilized), tried (attempted), died (passed away).
- Definite statements when they're true: "was the first", "is the only".
- Qualifiers where there is real doubt: very, perhaps, tends to.
- Some ordinary wordiness: "in order to", "the fact that", "as a result of".
- A writer who can explain every choice and every source.

## 11. Signs the page calls unreliable (don't "fix" these)

Perfect grammar; a mix of casual and formal tone; "bland" or "robotic" prose; "fancy" or academic prose; transition words such as Additionally or Consequently on their own; unsourced content; bizarre markup; correct markup. Never add typos, slang or roughness to sound human.

## 12. Dates and models

Each model generation has its own habits, so a sign counts for more or less depending on when the text was written: "delve" peaked in 2023 and early 2024, em dashes faded from the newest models around September 2026, and "rather than" disclaimers appeared around July 2026. As of October 2026 the page names the most common signs in new AI text as Markdown, AI edit summaries, hedging disclaimers about sources, vague expressions of connection, and stress on listings in databases and records.
