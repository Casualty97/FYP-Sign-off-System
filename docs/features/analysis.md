# Feedback analysis (rules, BERT, Ollama)

**Owner:** Role 3, Jun Kai

**Where the code is**

- backend/features/analysis/wordRules.js (what the words of a text say: the tone, the reason for it, the flagged words)
- backend/features/analysis/cacheStore.js, flagged.js
- backend/features/analysis/summary.js (the sentences on top of Feedback Reports)
- analysis routes still inside backend/features/admin/routes.js (analysis_modes, classifySentiment, feedback-insight-summary)
- frontend/admin/js/analysis.js

**What it does**

Classifies feedback as positive, neutral or negative with rules, the BERT model (@xenova/transformers, loaded on first use) or an Ollama model (phi3, qwen, gemma), caches results, flags inappropriate text and builds the insight report. When the Visitor Data Archive deletes feedback, cacheStore.purgeTexts removes the cached analyses of texts that no remaining feedback uses.

The summary above the result comes from `summary.js`, with fixed rules and without AI: fewer than 5 responses have no overall tone, a tone needs more than half of all responses (neutral ones count too), everything else is called mixed with its three numbers. A concern or a compliment is named when at least two responses mention it. It covers all feedback that is not archived or deleted, and the period shows the day of the first and of the last response.

The chart "Text responses over time" counts texts, not visitors: one visitor can give several answers. It counts the texts that hold an opinion (positive, neutral or negative). By the rules a text such as "Climate Change" judges nothing, so it is read and counted in the sentence above, but it is not in the chart. Pledges are not in it. It holds the feedback that is not archived, so it begins at the oldest text that was read, or later when a shorter range is chosen. From there to today every day stands in it, a day without feedback as 0, and the first day of a range is whole (rangeStart and buildTimelineFromItems in frontend/admin/js/analysis.js, tests in tests/unit/monthsAgo.test.js). "Feedback trends" on the Dashboard counts sign offs, those with archived or deleted feedback too, so the two charts show different numbers.

The flagged list on Feedback Reports has one row per submission, the newest first. It shows five rows, and "Show all ... submissions" under the list opens the rest, so the analysis below stays within reach (25 Dec 2026). The number beside the title counts all of them.

The Xenova, Qwen, Gemma and LocalGPT modes follow the Local AI models switch of the incident settings (`localAi` in backend/data/aiops-settings.json, 17 Nov 2026). Off, or when the page could not read the switch: the page leaves these modes and the AI cache storage button out, so only the rule-based analysis stands there (refreshAnalysisModes in frontend/admin/js/analysis.js, run when Feedback Reports opens), and GET /feedback-insight-summary answers 409 before any analysis starts or any result is cached. Rule-Based Analysis always works. A mode that is not one of these gets 400.

**How the rules read a text** (backend/features/analysis/wordRules.js, 26 Dec 2026)

- One function, judge(text, question), is behind Feedback Reports, the Dashboard notice "Negative feedback needs review" and the flagged list. Before this change the pages looked for pieces of text, so "tissue" held "issue".
- A word counts whole, with its usual endings. "Not", "never" and "without" reach the next few words of the same part of the sentence. Fixed phrases such as "not bad" and "waste of time" are read first.
- A sentence about the environment, a lesson and most questions say nothing about the visit, so "plastic is bad for turtles" is neutral. With praise and a complaint in one text, one side needs two words more than the other.
- Neutral also means that the rules do not know. They read English, some Singlish, a few Malay words and emoji, but no Chinese or Tamil, and they do not see irony ("nice try" counts as praise). "Because of" under a response shows the words that decided.
- Only an answer with an opinion counts: praise, a complaint, both, or a word such as "ok". A chosen topic ("Climate Change"), a lesson, or words the rules do not know (another language) are read but not counted. The page says how many answers were read, and the share of negative answers behind the Dashboard notice (3 or more, and 30% or more) is taken from the opinions of this week. The report uses the same limit for "Many negative answers", so it never says "No common concern in the words of the answers" when the Dashboard asks for a review. With an AI engine every answer counts as before.
- The concerns, compliments, examples and suggested actions come from the parts of the text that made its tone. The ratings from 1 to 5 are not read. Without a concern the suggested actions say so: "No common concern in the words of the answers", and that a low rating without words is not counted. Until 29 Dec 2026 it said "Nothing to act on yet".
- The rules were built and tested with made up sentences (tests/unit/helpers/visitorSentences.js). They are no measurement of real feedback, so the page gives no accuracy figure.

A pledge says nothing about the visit. In every mode the pledges are left out of the tone, the categories and the Dashboard notice, and the summary shows how many were left out.

Flagged words (backend/features/analysis/flagged.js): a submission is on the flagged list of Feedback Reports, and gets no leaf on the tree, when its pledge or one of its answers holds a word of the list. Since 26 Dec 2026 a mild word such as "bad", "problem" or "error" does not count when "not" takes it back ("not bad", "no problem") or when the words next to it speak of the environment ("climate change is a big problem"). Insults always count, also after "not". The rules never look at the question, because the tree gets the answers of a visitor as one text without the questions. In that one text the end of an answer can meet the start of the next ("No" and "bad service"), so in rare cases the list flags a submission that still has its leaf. The list leaves out archived submissions, the tree still hides them. A flagged word in the name is shown as "In the name" and hides nothing. In a pledge the word "rubbish" does not count (25 Dec 2026): one of the pledges that the kiosk suggests is to pick up rubbish, and before this change everybody who chose it got no leaf. In an answer the word still counts. A test checks every suggested pledge of the default settings.

**Two analyses at the same time** (backend/features/admin/analysisRuns.js, tests in tests/unit/analysisRuns.test.js)

- Rule-based: any number of people can press Analyze feedback at the same time, and everybody gets the result.
- Xenova, Qwen, Gemma and LocalGPT: one run at a time. A newer run stops the older one, and the page of the older one says at once that a newer analysis was started. Before 26 Dec 2026 that page got no answer and kept saying "Analyzing".
- A run whose page was closed stops asking the model.

**How a model answer is read** (backend/features/admin/feedbackModels.js)

- Each comment goes to Ollama with a JSON schema as its `format` (Ollama's structured output) and temperature 0. The schema allows one field, `sentiment`, set to positive, negative or neutral, so the same comment gets the same answer each time.
- The reply is read strictly by readAnswer: only a JSON object with exactly that one field and one of the three words in lower case counts. Free text, extra fields and other words are not an answer. The reply must also say it finished: `done` must be true, and `done_reason`, when the reply has one, must be "stop". A reply with no `done`, or one that stopped for another reason (its length limit, a model unload), is not an answer even when its text looks like one. A reply with done true and no `done_reason` still counts, because older Ollama versions did not send that field. A real qwen2.5:3b reply on Ollama 0.40.19 on 18 December 2026 had done true and done_reason "stop". Before December 2026 the first word of a free text reply was taken, so "Positive in some respects but overall negative" was read as positive.
- A call that fails or an answer that cannot be read stops the run with an error that names the model. Nothing is counted or cached as neutral, and the answers so far are not shown.
- A check on 17 December 2026 with four made up comments gave a valid JSON answer from all three models (qwen2.5:3b, gemma2:2b, phi3) on Ollama 0.40.19. This shows the format works with these models. It does not measure how accurate they are on real mixed comments: a reply that passes readAnswer is a well formed answer, not a correct one, so this page gives no accuracy figure for any of the models.

**The answer cache** (backend/features/analysis/cacheStore.js)

- Each answer is stored per mode, model and normalised comment text, in the JSON file, the feedback_analysis_cache table or both (the storage setting on the page).
- The cache key includes a version number. Version 2 (December 2026) means an answer cached under version 1 is not used any more, because it may be a failed or unreadable model call that the old code counted as neutral, or a reply read by the old first word rule. Each comment is asked again once per model.
- A fresh answer replaces the version 1 copy of the same comment for the same mode and model, in the file and in the table. Version 1 copies of comments that are never asked again stay in the cache unused until they are deleted by hand.
- Only positive, negative or neutral is stored. A missing or other answer is skipped instead of being saved as neutral.
- When a sign off is deleted for good on the Feedback pages (one, the ticked ones or by date), or by the Visitor Data Archive, the stored answers of its typed texts go too: from the table, the file and the memory of the server (28 Dec 2026). Before, the words of the visitor stayed there. A text that another visitor also typed ("Good") is asked once more at the next report. An AI report that read the text before the deletion does not store it again. When the file cannot be changed, the message after the deletion names it, so staff can delete it by hand. A note without any words (`feedback-analysis-cache.json.held`) then stands beside it, and the next start throws the old file away instead of reading it. Words that a deletion before this update, or a script such as clear-feedback.sql, left there go too: two minutes after each start the server compares the stored texts with all sign offs that still exist, hidden and archived ones too, and removes only the others. A file that nobody can read goes as a whole, because it is only a store and the model answers again. When the database or the file does not answer, it tries again every 15 minutes. Tests: tests/unit/deletedAnswers.test.js.
- A run that stops at a failed call or because the model modes were switched off keeps the answers that did come back. A run that is cancelled part way (the admin leaves or starts another analysis) saves nothing, so its comments are asked again on the next run.

**Routes** (from tests/contracts/routes.snapshot.txt)

| Method | Path | Registered in |
|---|---|---|
| GET | `/api/admin/feedback-analysis-cache-storage` | backend/features/admin/routes.js |
| PUT | `/api/admin/feedback-analysis-cache-storage` | backend/features/admin/routes.js |
| GET | `/api/admin/feedback-insight-summary` | backend/features/admin/routes.js |
| GET | `/api/admin/flagged-feedback` | backend/features/admin/routes.js |
| POST | `/api/admin/translate` | backend/features/admin/routes.js |

**Task-sheet items for this feature**

- LLM health check (Ollama /api/tags). Since December 2026 a failed or unreadable model answer stops the run with an error instead of returning "neutral".

**Known issues (from the October 2026 review, line numbers refer to the layout before the restructure where noted)**

- Fixed 26 Dec 2026: the address /feedback-sentiment-analysis is gone. No page called it, and one call ran the local model over every answer in the database, one after the other, inside the admin server.
- Fixed in December 2026: Ollama calls used to fail to "neutral" with no sign in the admin page, and engine failures were cached as "neutral" forever (old 2426-2447). See "How a model answer is read" and "The answer cache" above.
- cacheStore never persists hit statistics and rewrites the whole JSON cache on every run with no pruning (cacheStore.js 404-473).
- pledgeSentiment retries a failed local-model load on every neutral pledge, before the feedback INSERT (pledgeSentiment.js 22, 70-75).

---
Generated from the route snapshot plus hand-written notes on 2026-10-31. Update this page when you change the feature.
