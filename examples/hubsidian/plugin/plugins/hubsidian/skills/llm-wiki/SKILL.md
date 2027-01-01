---
name: llm-wiki
description: Build and grow an LLM wiki, a second brain made from sources. Use when the user wants a wiki or a knowledge base that grows with sources, or works in one by adding a source, asking it a question or having it reviewed.
---

A wiki is **compiled** knowledge (Karpathy's LLM Wiki). Each source is worked into the pages once, so the next question starts from what is already known and not from the raw text. The user picks the sources and asks. You write every page.

A wiki is a Hubsidian vault. Load the `hubsidian` skill first: it has the commands, the format of a note, and the comments.

| In the vault | What it is |
|---|---|
| `tools/`, `concepts/`, `sources/`… | The pages: one folder for each type, in the plural, also when the type has one page. The reader sees the structure of the wiki in the list of files |
| `raw/` | The sources. They are the proof behind each claim, so a file never changes after you save it |
| `schema.md` | The types of pages and their attributes. A guide that you keep up to date; no program checks it |
| `index.md` | What the wiki is about, each page under its type with one line, and the questions still open. You find pages through it, so a page that is not in it is lost. Put the types that the reader wants first at the top, and `sources` last: the folders in the list follow this order |
| `log.md` | What happened, and when. A new session reads its end to catch up |
| `all-pages.base` | A table of the pages by type, which stays up to date by itself |

Only the files in this table stay at the top of the vault.

After each piece of work, update `index.md`, add an entry to the end of `log.md`, and run `check`. Fix what it reports in the files you wrote. Tell the user about faults in files that were there before.

## Start a wiki

1. Make the vault with `new`. It refuses a folder that has files: there, make `.obsidian/app.json` with `{}` and `index.md` by hand. If the folder has an `index.md`, `schema.md` or `log.md` of its own, ask the user where the wiki goes.
2. Add the start files, and fill in their dates: `mkdir -p <vault>/raw && cp -n <this skill's folder>/templates/* <vault>/`.
3. Fit `schema.md` to what the user wants from the wiki: split, rename, add or drop types. A wiki to compare tools needs `tool` and `vendor` more than `entity`.
4. Write `index.md`, with links to `[[schema]]`, `[[log]]` and `[[all-pages.base]]`.
5. Add these lines to `CLAUDE.md` in the vault, so that a session that starts there knows the rules. Keep what the file already has:

   ```md
   This folder is an LLM wiki about <topic>. `schema.md` holds its page types.
   Load the `hubsidian:llm-wiki` skill before you read or change it: it holds the rules.
   ```

## Add a source

1. Copy it to `raw/<date>-<name>.md`, with the date of today, also a web page or pasted text, because the original can change. The date keeps its name different from the page about it. Above the text, add the properties `description`, `url` and `published`, those that it has. Make the copy pass `check` before you save it: make relative links absolute, and put a link that leads nowhere in backticks. A PDF or a picture stays as it is, and so does a file that the user put in `raw/`.
2. Give the user a short brief of what matters in it, and go on. They comment on the pages.
3. Write the page of the source, then update **every** page that it touches. A source with only its own page is filed, not compiled.
   - Give each claim its source in the text: `(source: [[raw/2026-01-15-acme-pricing|Acme pricing]])`. List the same files in `sources`. Keep exact numbers, dates and quotes, and say what is your own conclusion.
   - When sources disagree, keep both claims with their sources. If the newer one says that something changed, put the new fact first and say since when. The page of an older source still tells what that source said: add only a link to the newer one.
4. Let the schema grow. When a kind of thing or an attribute keeps coming back, and the user would ask for it by that name, add it to `schema.md`, bring the pages it concerns in line, and tell the user. One page is not yet a type, unless no type fits it. When a type is renamed, split or dropped, move its pages to the folder of their new type.

## Answer a question

Start from `index.md`, and go to `raw/` only for what the pages do not have. Link to the pages you used; a saved answer has them in `based-on`, and cites `raw/` as each page does. Offer to save an answer that took work, such as a comparison, as a page of the type `answer`: else it is lost with the chat.

## Review the wiki

After `check`, look for what it cannot see: pages that contradict each other, claims that a newer source made old, things that many pages name and that have no page, types that no longer fit, and questions that the wiki cannot answer yet. Tell the user what you found before you rewrite pages.
