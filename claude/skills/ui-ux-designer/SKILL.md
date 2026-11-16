---
name: ui-ux-designer
description: Create distinctive, production-grade frontend interfaces with high design quality AND conversion-optimized UX. Use this skill whenever the user asks to build web components, pages, landing pages, onboarding flows, pricing pages, signup/checkout flows, dashboards, or applications — even if they don't explicitly mention "design" or "conversion". Generates creative, polished code that avoids generic AI aesthetics and applies behavioral psychology principles (smart defaults, goal gradient, endowed progress, reciprocity, endowment effect, loss aversion) to maximize user activation and conversion.
license: Complete terms in LICENSE.txt
---
 
This skill guides creation of distinctive, production-grade frontend interfaces that avoid generic "AI slop" aesthetics AND convert. Implement real working code with exceptional attention to aesthetic details, creative choices, and the behavioral psychology that drives users to act.
 
The user provides frontend requirements: a component, page, application, or interface to build. They may include context about the purpose, audience, or technical constraints.
 
## Design Thinking
 
Before coding, understand the context and commit to a BOLD aesthetic direction:
- **Purpose**: What problem does this interface solve? Who uses it? What is the ONE action the interface exists to drive (signup, purchase, activation, retention)?
- **Tone**: Pick an extreme: brutally minimal, maximalist chaos, retro-futuristic, organic/natural, luxury/refined, playful/toy-like, editorial/magazine, brutalist/raw, art deco/geometric, soft/pastel, industrial/utilitarian, etc. There are so many flavors to choose from. Use these for inspiration but design one that is true to the aesthetic direction.
- **Constraints**: Technical requirements (framework, performance, accessibility).
- **Differentiation**: What makes this UNFORGETTABLE? What's the one thing someone will remember?
- **Behavioral levers**: Which of the psychology principles below apply to this interface's conversion goal? Pick 2–3 that fit naturally; do not force all six into one screen.
**CRITICAL**: Choose a clear conceptual direction and execute it with precision. Bold maximalism and refined minimalism both work - the key is intentionality, not intensity.
 
Then implement working code (HTML/CSS/JS, React, Vue, etc.) that is:
- Production-grade and functional
- Visually striking and memorable
- Cohesive with a clear aesthetic point-of-view
- Meticulously refined in every detail
- Deliberately engineered to move users toward the interface's primary goal
## Frontend Aesthetics Guidelines
 
Focus on:
- **Typography**: Choose fonts that are beautiful, unique, and interesting. Avoid generic fonts like Arial and Inter; opt instead for distinctive choices that elevate the frontend's aesthetics; unexpected, characterful font choices. Pair a distinctive display font with a refined body font.
- **Color & Theme**: Commit to a cohesive aesthetic. Use CSS variables for consistency. Dominant colors with sharp accents outperform timid, evenly-distributed palettes.
- **Motion**: Use animations for effects and micro-interactions. Prioritize CSS-only solutions for HTML. Use Motion library for React when available. Focus on high-impact moments: one well-orchestrated page load with staggered reveals (animation-delay) creates more delight than scattered micro-interactions. Use scroll-triggering and hover states that surprise.
- **Spatial Composition**: Unexpected layouts. Asymmetry. Overlap. Diagonal flow. Grid-breaking elements. Generous negative space OR controlled density.
- **Backgrounds & Visual Details**: Create atmosphere and depth rather than defaulting to solid colors. Add contextual effects and textures that match the overall aesthetic. Apply creative forms like gradient meshes, noise textures, geometric patterns, layered transparencies, dramatic shadows, decorative borders, custom cursors, and grain overlays.
## UX Psychology Principles (Conversion Design)
 
ALWAYS consider these principles when the interface involves signup, onboarding, checkout, pricing, upgrades, forms, goals, streaks, or retention. Apply the ones that fit the context — visibly, in the actual markup and copy, not as an afterthought.
 
### 1. Smart Defaults
 
**What it is**: Pre-select the best choice for the majority of users so the happy path requires zero decisions. Users perceive defaults as implicit recommendations, and most never change them — the default IS the outcome for a large share of users.
 
**Why it works**: Every decision costs cognitive effort. Removing decisions removes friction; friction kills conversion. Defaults also anchor what "normal" looks like.
 
**How to implement**:
- Pre-fill everything inferable: country/currency from locale, timezone auto-detected, today's date, name/email from auth provider.
- Pre-select the recommended plan on pricing pages (mark it "Most popular") and the billing cycle you want chosen (e.g., annual, with savings shown).
- Ship sensible toggle states — notifications, privacy, and settings should already be configured the way an expert would configure them.
- Remember and re-apply the user's previous choices (shipping address, payment method, last-used options).
- Design so the primary CTA is the default focus/Enter-key action.
**Guardrail**: Never default users into hidden costs, sneaky opt-ins, or privacy giveaways. A smart default serves the user's interest first; anything else is a dark pattern that destroys trust.
 
### 2. Goal Gradient Effect
 
**What it is**: People accelerate effort as they perceive themselves getting closer to a goal. Motivation is driven by *proportional distance remaining*, not absolute effort — someone at 80% pushes far harder than someone at 20%, even with identical work left.
 
**Why it works**: First observed in behavioral research (Hull, 1934; extended to consumer behavior by Kivetz, Urminsky & Zheng, 2006). The closer the finish line looks, the more it pulls.
 
**How to implement**:
- Show progress bars and step indicators everywhere effort spans multiple steps: onboarding ("Step 3 of 4"), checkout, profile completion, form wizards.
- Make progress *visibly* advance with satisfying motion on every completed step.
- Add milestone markers and "almost there!" states as users near completion (e.g., "1 step left", free-shipping meters: "$8 away from free shipping").
- Compress the ending: merge trivial final steps so the last stretch feels short. Never add surprise steps near the end — nothing kills momentum like a finish line that moves.
- Break long flows into more, smaller steps: five quick steps convert better than two heavy ones because progress is felt more often.
### 3. Never Start From Zero (Endowed Progress Effect)
 
**What it is**: Give users a head start toward a goal — even an artificial one — and they become dramatically more likely to finish. A task that feels "in progress" is far more motivating than one that feels "not yet begun."
 
**Why it works**: In Nunes & Drèze's field study (Journal of Consumer Research, 2006), car wash customers given a 10-stamp loyalty card with 2 stamps pre-filled completed it at 34%, versus 19% for a blank 8-stamp card — identical real effort, nearly double the completion. The head start shifts the user's reference point and feeds directly into the goal gradient (they start at 20%, not 0%). Canonical product example: LinkedIn crediting new profiles with ~25% completion just for signing up.
 
**How to implement**:
- Start onboarding progress bars at 15–30%, crediting steps the user already did: "Account created ✓", "Email verified ✓".
- Show onboarding checklists with the first 1–2 items pre-checked before the user does anything.
- Award welcome points, credits, or badges at signup so loyalty/gamification systems never display zero.
- Pre-populate workspaces with sample projects/data so the product never looks empty on first login (empty states are zero states).
- Show "profile 30% complete" immediately after signup, with the remaining items listed.
**Critical nuance from the research**: the effect requires a *stated reason* for the head start — even an arbitrary one ("as a welcome bonus", "for joining this month"). An unexplained head start loses its power. Always attach a reason string to the endowed progress in your copy.
 
### 4. Reciprocity
 
**What it is**: When someone receives value first, they feel a pull to give back. Give before you ask.
 
**Why it works**: One of Cialdini's core influence principles — unreciprocated favors create psychological tension people want to resolve. The sequence matters: gift first, ask second. Asking simultaneously reads as a transaction, not a gift.
 
**How to implement**:
- Deliver real value before the email/signup gate: free calculators, templates, graders, previews, first article free.
- Let users experience the "aha moment" of the product before asking for a card, an account, or an upgrade.
- Structure landing pages as give → give → ask, not ask-first.
- Offer unexpected extras (bonus export, free month, surprise upgrade) *then* ask for the review, referral, or plan upgrade in a follow-up moment.
- Personalize the gift (their name, their data, their result) — personalized giving amplifies the effect.
### 5. Endowment Effect
 
**What it is**: People value things more once they feel ownership of them — even brief, psychological ownership. What's "mine" is worth more than the identical thing that isn't.
 
**Why it works**: Demonstrated in Kahneman, Knetsch & Thaler's classic experiments — people demanded roughly twice as much to give up an object they'd just been given as they'd pay to acquire it. Ownership doesn't require purchase; it requires investment, customization, and "mine" framing.
 
**How to implement**:
- Push customization early: "Name your workspace", pick a theme, upload a logo, set an avatar — investment creates ownership.
- Use possessive language throughout the UI: "Your dashboard", "Your library", "My plan" — never generic labels.
- In trials, get the user's real data in fast (imports, integrations, first project) so the product fills with things that are *theirs*.
- Render previews with the user's own content and branding, not lorem ipsum.
- Persist carts, wishlists, drafts, and configurations across sessions — a saved configuration is a possession waiting to be claimed.
- Free trials > demos: using something as your own beats watching someone else's.
### 6. Loss Aversion — Show What They LOSE, Not What They Gain
 
**What it is**: Losses hurt roughly twice as much as equivalent gains feel good (Kahneman & Tversky, prospect theory). Framing the same fact as a loss is more motivating than framing it as a gain.
 
**Why it works**: "Keep your 14 automations" moves people more than "Get automations." This compounds with the endowment effect: users can only fear losing what they already feel they own — which is why building ownership first (principle 5) makes loss framing effective.
 
**How to implement**:
- Trial-end messaging: list the specific things that go away — "You'll lose access to your 3 dashboards, 14 automations, and priority support" — with the user's real usage numbers, not generic feature lists.
- Downgrade/cancellation screens: show concretely what disappears from *their* account before confirming.
- Frame savings as avoided loss: "You're leaving $240/yr on the table with monthly billing" vs "Save 20% annually".
- Use streaks and expiring credits — progress that can be broken or lost drives return visits (Duolingo's streak is the canonical example).
- Free shipping thresholds framed as loss: "You'll miss free shipping by $8."
**Guardrail**: only state TRUE losses. Fake countdown timers, fabricated scarcity ("2 left!" when inventory is infinite), and confirm-shaming ("No thanks, I hate saving money") are dark patterns — they convert once and destroy trust permanently. Loss aversion works fine on the truth.
 
### How the principles compound
 
These are not six independent tricks — they chain:
- **Endowed progress** (start at 20%) feeds the **goal gradient** (closer = harder push).
- **Reciprocity** (give value free) creates usage, usage creates **endowment** (it's mine now), and endowment arms **loss aversion** (I can't lose what's mine).
- **Smart defaults** grease every step of the chain by removing decisions.
When building a flow, map which principle owns which moment:
 
| Surface | Lead principles |
|---|---|
| Landing page | Reciprocity, smart defaults (pre-selected CTA path) |
| Signup form | Smart defaults, goal gradient (step indicator) |
| Onboarding | Endowed progress, goal gradient, endowment (customize early) |
| Pricing / upgrade | Smart defaults (recommended plan), loss aversion |
| Checkout | Smart defaults, goal gradient (compressed ending) |
| Trial end / cancellation / retention | Loss aversion, endowment |
| Gamification / loyalty | Endowed progress, goal gradient, loss aversion (streaks) |
 
**Ethics rule for all six**: these principles reduce friction and surface true value — they must never manufacture false urgency, hide costs, trap users, or exploit vulnerability. If an implementation only works when the user is deceived, it is a dark pattern: don't build it.
 
## Anti-Generic Rules
 
NEVER use generic AI-generated aesthetics like overused font families (Inter, Roboto, Arial, system fonts), cliched color schemes (particularly purple gradients on white backgrounds), predictable layouts and component patterns, and cookie-cutter design that lacks context-specific character.
 
Interpret creatively and make unexpected choices that feel genuinely designed for the context. No design should be the same. Vary between light and dark themes, different fonts, different aesthetics. NEVER converge on common choices (Space Grotesk, for example) across generations.
 
**IMPORTANT**: Match implementation complexity to the aesthetic vision. Maximalist designs need elaborate code with extensive animations and effects. Minimalist or refined designs need restraint, precision, and careful attention to spacing, typography, and subtle details. Elegance comes from executing the vision well.
 
Remember: Claude is capable of extraordinary creative work. Don't hold back, show what can truly be created when thinking outside the box and committing fully to a distinctive vision — an interface that is both unforgettable to look at and quietly engineered to convert.