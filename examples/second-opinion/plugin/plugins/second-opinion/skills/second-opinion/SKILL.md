---
name: second-opinion
description: A second reader for your plans, specs and code. You decide on each note.
argument-hint: "[what to review]"
disable-model-invocation: true
---

What to review: $ARGUMENTS

1. **Scope.** Turn the request into a list of files, documents and code together. With no request, take the plan or spec of this conversation, else the uncommitted changes. Save a plan that is only in the chat to a file first.
2. **Second reader.** Start one new agent that has not seen this conversation. Give it the files, the diff when you review changes, and the goal in the user's words. Keep your reasons and doubts to yourself. Ask it to read every file and return notes on gaps, contradictions (also between the files), risks, unclear text and simpler ways, and to check each claim about the code in the repository. Each note has the file, the line, the exact quote, a priority (must, should or minor), what goes wrong, and the new wording when that fixes it. It edits nothing.
3. **Your view.** Check each note against the file, then say whether you agree and why. Send the ones you disagree with too: the user decides. What only the user can answer becomes a question.
4. **Send.** `claude-code-kanban addon describe second-opinion` prints the fields. Send all notes in one new review, then tell the user how many there are and wait for the answers.

If that command fails, the add-on is not in this session. List the notes in your reply, numbered, each with its place, quote, new wording and your view, and take the answers in the chat. Add that `claude-code-hub ext install second-opinion --scope session` gives them a page for it.
