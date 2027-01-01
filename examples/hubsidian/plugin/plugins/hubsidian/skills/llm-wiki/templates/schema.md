---
description: The types of pages in this wiki, and the attributes of each type
updated: YYYY-MM-DD
---

# Schema

Each page has one type. It is in the folder of that type, such as `concepts/` for `concept`, and has the attributes of the type at its top. An attribute without a value is left out. An attribute that names a page or a source is a link in quotes.

This schema grows with the wiki: the agent adds, splits, renames or drops types and attributes as the sources show what keeps coming back, and writes it in [[log]].

## All pages

| Attribute | Value | What it holds |
|---|---|---|
| `type` | text | One of the types below |
| `description` | text | One line that tells the reader what is in the page |
| `sources` | links | The files in `raw/` that the page rests on |
| `updated` | date | When the content last changed |

## Type: source

One source that was added: what it says, and what is worth keeping from it.

| Attribute | Value | What it holds |
|---|---|---|
| `author` | text or link | Who wrote it |
| `published` | date | When it came out, to see which of two claims is newer |
| `url` | text | Where it came from |

## Type: concept

An idea, a method or a topic that more than one source can add to.

| Attribute | Value | What it holds |
|---|---|---|
| `aliases` | list | Other names for it |
| `related` | links | The concepts next to it |

## Type: entity

A thing with a name: a person, an organization, a product, a tool, a place. When one kind gets attributes of its own, make it a type.

| Attribute | Value | What it holds |
|---|---|---|
| `kind` | text | What it is, such as `person` or `tool` |
| `aliases` | list | Other names for it |
| `url` | text | Its own site |

## Type: answer

An answer worth keeping, such as a comparison or a conclusion from several pages.

| Attribute | Value | What it holds |
|---|---|---|
| `question` | text | The question, as it was asked |
| `based-on` | links | The pages that the answer comes from |
