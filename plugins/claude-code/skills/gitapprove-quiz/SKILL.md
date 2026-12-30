---
name: gitapprove-quiz
description: Use when the user asks to be quizzed on a pull request, to take GitApprove's Quiz me, or runs /gitapprove-quiz. Runs the multiple-choice quiz with the user, one question at a time, and passes on the user's own answers.
---

# Quiz me (run the quiz with the user)

Quiz me is the human reviewer's own check of how well they understood a pull request. The value is the user's answers. This skill has you present the questions and pass on what the user chooses. It does not have you take the quiz.

## Ground rules (read these first)

- Start or answer a quiz only when the user asks you to in this conversation. Running `/gitapprove-quiz` or asking to be quizzed is that ask.
- Never choose an option for the user. Never guess, hint at, rank, or reveal the right answer, before or after the user has chosen, unless the user explicitly asks you to take the quiz for them (for example "answer it for me"). A request to run the quiz, a request for the next question, or a vague reply is not that. If the user does ask you to answer, answer only the questions they name, and say plainly in your reply that you answered.
- Wait for the user's own choice for each question. If the user's reply does not clearly pick one option (A to D, or 1 to 4), ask again. Do not infer a choice from silence, from "I don't know", or from "you pick".
- Do not call the answer operation before the user has chosen. An answer is stored once and cannot be changed, so a wrong guess you send is the user's score.
- Show an explanation and its citations only after that question has been answered, and only what the server returned for it. Show the score only when the attempt is complete.
- Do not read the diff or the code to work out the answers while the quiz is running, and do not search for them. The point is that the user does it.
- Stay neutral: no praise or blame beyond what the explanation says.

## 1. Find the pull request and the tools

- The pull request is the GitApprove id in the GitApprove context line the mod adds to a prompt that mentions a PR ("pull request: #12 (GitApprove id ...)"). If there is none, ask the user which PR. Do not guess.
- The quiz has three operations. Use whichever of these this session has:
  - GitApprove MCP tools: `get_quiz`, `start_quiz`, `answer_quiz_question`.
  - The CLI: `gitapprove quiz show <pr-id>`, `gitapprove quiz start <pr-id> [--retake]`, `gitapprove quiz answer <pr-id> <attempt-id> <question-number> <option>` (the question number counts from 1, as printed). The option is 1 to 4 or A to D, as shown to the user.
- If neither is available, say so and point the user to the Quiz tab of the GitApprove pane (`/gitapprove`, then key 7), which does the same thing. Do not call the HTTP API by hand.

## 2. Read the state, then start if needed

- Call the show operation (`get_quiz`) first. It never starts a quiz and costs nothing.
- `status: "declined"`: tell the user the `declineReason` as given and stop. A plain start serves the decline without generating; only an explicit retry (`retake: true` / `--retake`) regenerates, and that is billed — do that only when the user asks.
- `status: "none"`: the user has not started. Starting may use AI credits the first time for a PR head, because it generates the questions. Say that in one line, then start (`start_quiz`) since the user asked to take the quiz. A cached set and a retake cost nothing.
- `status: "ready"` and `attemptStatus: "in_progress"`: resume at `currentQuestionNumber`. Tell the user they are resuming.
- `status: "ready"` and `attemptStatus: "completed"`: tell the user the attempt is finished and the score, and offer a retake. Start a retake (`start_quiz` with `retake: true`, `--retake`) only if the user says yes.
- Errors: 402 means an active GitApprove subscription or trial is needed. 429 means rate limited: wait and try again later. 503 means Quiz me is temporarily unavailable. Report these in one line and stop. Do not retry in a loop.

## 3. One question at a time

For the current question:

1. Show the question number out of the total (`currentQuestionNumber` of `total`), the question, and its four options labeled A to D exactly in the order and wording the server sent. Do not reorder, shorten, or add to them.
2. Ask the user to pick one. Then stop and wait for their reply.
3. When the user picks, call the answer operation with the attempt id, the question number (`questionNumber`, counted from 1), and the option they chose, as a number from 1 to 4 (`chosenOption`; A is 1) or, for the CLI, as the letter or 1 to 4 they gave.
4. Show whether they were right, the explanation, and the citations (file and line), as returned. Then go to the next question the result names (`nextQuestionNumber`). Ask whether they are ready first if they seem to be reading.

Do not send two answers in one turn, and do not move on without the user's reply to the current question.

## 4. Finish

- Only when the result says `completed`, give the score (`score` of `total`) as returned. Before that, say nothing about how they are doing.
- Offer a retake. It is free and shuffles the option order. Do not start one unless the user says yes.
- Do not post the result anywhere, comment on the PR, or run any other GitApprove write. Quiz me writes nothing to GitHub.
