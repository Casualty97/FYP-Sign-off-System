# Feedback questions

**Owner:** Role 1, Zihan

**Where the code is**

- routes inside backend/features/admin/routes.js and backend/features/feedback/routes.js; tables questions and question_options
- backend/features/admin/questionChange.js (what a save of a changed question does)
- frontend/admin/js/questions.js; rendered by frontend/feedback/js/questions.js

**What it does**

Admins create, order and delete the ESG questions and their options; the kiosk renders them. Since 31 Oct the admin list also shows inactive questions so they can be re-activated.

**When the text of a question changes** (backend/features/admin/questionChange.js, tests in tests/unit/questionChange.test.js, 26 Dec 2026)

An answer only holds the id of its question. Every list, report and export reads the text by that id, so new words in the same row would also stand above answers that were given to the old words.

- A changed text is saved as a new question with the same type and a copy of the options. The old question is turned off and keeps its text and its answers. It also works like this when nobody has answered yet, because a visitor can have the form open at that moment.
- As soon as the text differs, the Edit card offers a second choice for a typo: "As the same question in better words". Then the text of the row changes, and the answers given so far show the new text too. The rules that find good and bad answers read the text of the question as well, so Feedback Reports and the Dashboard alerts can judge old answers in another way after it. A second space or a line break between two words is not a new text.
- The display order, Required and Active change in place. The type and the options cannot be changed, and the server refuses a request that tries it.
- A tablet that has the old form open signs off as usual. It sends the id of the question on its screen, and the sign off also saves an answer to a question that is turned off by now. The tablet reads the questions only when its form page loads, not between two visitors. So its answers stand under the old question until the page is loaded again, for example when the kiosk is closed and opened again or when the server starts again.
- Delete turns a question with answers off. A question without answers is really gone, and a tablet that still has it on its form then signs off without that answer. The Delete window says so. So wait with the Delete of an old question until the tablets have loaded the new form. Delete looks at the question with its row locked. An answer that is just being saved at that moment is kept, and the question is only turned off then.
- When one person saves a question and another one deletes it in the same moment, one of them is first. The other one is told that the question was changed or deleted in the meantime, and nothing is saved for them.
- A report over the change has both questions, each with its own answers: two headings in Data Export, two texts in Feedback Reports and in the archive files.
- To go back to the old text, turn the old question on again and the new one off.
- Save and Delete send what the page had read. When the question was changed since, by somebody else or by an own Save whose answer was lost, nothing is saved, the page says what changed, and what was typed stays on the card. When another active question has the typed text already, the page says that too.
- When no answer comes back after Add question, nobody knows whether it was saved. The page says so, and the next press looks at the list first: a question that is there already is not added again.
- While a Save is on its way its card is locked, so nothing that is typed after it gets lost.
- The audit log has one row for a new text: with the numbers of the old and of the new question, or with "same question in better words".

What cannot be repaired: before this change every new text replaced the old one, and no table and no audit row kept the old text. Answers that were given before such a change stay under the newest text. Only files that were made before such a change can still have the old text: a downloaded Data Export, a file of the Visitor Data Archive, or a copy of the database (from an update of the kiosk or from an export of its data).

**Routes** (from tests/contracts/routes.snapshot.txt)

| Method | Path | Registered in |
|---|---|---|
| GET | `/api/admin/feedback/:id/questions` | backend/features/admin/routes.js |
| GET | `/api/admin/questions` | backend/features/admin/routes.js |
| POST | `/api/admin/questions` | backend/features/admin/routes.js |
| DELETE | `/api/admin/questions/:id` | backend/features/admin/routes.js |
| PUT | `/api/admin/questions/:id` | backend/features/admin/routes.js |
| GET | `/api/feedback/questions` | backend/features/feedback/routes.js |

**Known issues (from the October 2026 review, line numbers refer to the layout before the restructure where noted)**

- Required questions are enforced client-side only (feedback/routes.js validationRules never checks the answers).
- The sign off also copies the answers to the questions with the ids 2 and 3 into feedback.metadata (likedFeedback and improvementFeedback). A new text gives a new id, so that copy is empty as soon as the tablet has loaded the new form. No page reads the copy; the answers themselves are in feedback_answers.
- The form has translations for the questions it was delivered with, and finds them by the exact English words (frontend/feedback/js/language.js). A question with another text, also a corrected typo, shows in English in every language.
- The route list above names /api/admin/feedback/:id/questions, but no such route exists. Only a comment in admin/routes.js names it.

---
Generated from the route snapshot plus hand-written notes on 2026-10-31. Update this page when you change the feature.
