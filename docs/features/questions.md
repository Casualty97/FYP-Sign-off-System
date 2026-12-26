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

- A changed text is saved as a new question with the same type and a copy of the options. The old question is turned off and keeps its text and its answers. It also works like this when nobody has answered yet, because a visitor can have the form open at that moment. An old question without answers can be deleted.
- As soon as the text differs, the Edit card offers a second choice for a typo: "As the same question in better words". Then the text of the row changes, and the answers given so far show the new text too. One space or line break more is not a change of the text.
- The display order, Required and Active change in place. The type and the options cannot be changed, and the server refuses a request that tries it.
- A tablet that has the old form open signs off as usual. It sends the id of the question on its screen, and the sign off also saves an answer to a question that is turned off by now. The tablet shows the new text the next time its form page loads.
- A report over the change has both questions, each with its own answers: two headings in Data Export, two texts in Feedback Reports and in the archive files.
- To go back to the old text, turn the old question on again and the new one off.
- Save and Delete send what the page had read. When somebody else changed the question since, nothing is saved, the page says what changed, and what was typed stays on the card.

What cannot be repaired: before this change every new text replaced the old one, and no table and no audit row kept the old text. Answers that were given before such a change stay under the newest text. Only an archive file of the Visitor Data Archive that was written before the change still has the old text beside its answers.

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
- The sign off also copies the answers to the questions with the ids 2 and 3 into feedback.metadata (likedFeedback and improvementFeedback). A new text gives a new id, so that copy stays empty from then on. No page reads the copy; the answers themselves are in feedback_answers.

---
Generated from the route snapshot plus hand-written notes on 2026-10-31. Update this page when you change the feature.
