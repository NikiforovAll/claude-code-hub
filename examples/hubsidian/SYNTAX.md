# Obsidian syntax in Hubsidian

This table lists the syntax in [Obsidian's help](https://obsidian.md/help), under "Editing and formatting" and "Linking notes and files", and says what Hubsidian does with it. "Test" is the name of the test in `test/`. "Browser" means that it was checked in Chrome and has no test in this folder.

## Text

| Syntax | Shown | Test |
|---|---|---|
| Paragraphs, line breaks, `<br>` | Yes. A single line break always shows, which is Obsidian's default. The "Strict line breaks" setting is not read. | basic Markdown |
| Headings `#` to `######` | Yes | basic Markdown |
| Bold, italic, strikethrough, nested | Yes | basic Markdown |
| Highlight `==text==` | Yes | tasks, highlights… |
| Highlight colors `==🔴text==` (6 colors) | Yes | colors of a highlight |
| Backslash escapes, `1\.` | Yes | basic Markdown |
| Quotes | Yes | basic Markdown |
| Lists `-` `*` `+` `1.` `1)`, nested | Yes | basic Markdown |
| Tasks, with any character in `[ ]` | Yes, read-only | basic Markdown |
| Horizontal rule `***` `---` `___` | Yes | basic Markdown |
| Inline code, fences, nested fences, indented code | Yes | basic Markdown |
| Syntax highlight in code | Yes | Browser |
| Tables: alignment, `\|`, links and images in cells | Yes | basic Markdown |
| Footnotes `[^1]`, `[^name]`, on several lines | Yes | footnotes are numbered… |
| Inline footnotes `^[text]` | Yes | footnotes are numbered… |
| Comments `%%text%%`, inline and block | Hidden | tasks, highlights… |
| Mermaid diagrams | Yes | Browser |
| Mermaid nodes of the class `internal-link` | Yes, they open the note | Browser |
| Math `$…$` and `$$…$$` | Yes. A formula with an error, or longer than 5,000 characters, shows as its source in red. | math keeps its text; drawing: Browser |
| HTML | Yes, sanitized. No script, form or frame. | Browser |
| `query` search block | **No**: shown as code | None |

## Callouts

| Syntax | Shown | Test |
|---|---|---|
| All 13 types and their aliases, in any case | Yes | every callout type and alias |
| Own title, title only, foldable `+` `-` | Yes | callouts |
| Nested callouts | Yes | every callout type and alias |
| Unknown type | As a note, like Obsidian | callouts |
| Icons, own types from a CSS snippet | **No** | None |

## Links

| Syntax | Works | Test |
|---|---|---|
| `[[Note]]`, `[[Note.md]]`, `[[Note\|text]]` | Yes | links |
| `[text](Note.md)`, with `%20` or `<…>` | Yes | links |
| `[[folder/Note]]`, same name in two folders | Yes | links |
| `[[Note#Heading]]`, `[[Note#A#B]]`, `[[#Heading]]` | Yes | links |
| `[[Note#^id]]` | Yes, scrolls to the block | a block id names… |
| Block id on a paragraph, list item, list, table, quote or callout | Yes | a block id names… |
| Link to a note that does not exist | Marked as missing | links |
| Web links | Yes, in a new tab | links |
| `obsidian://` links | Yes, Obsidian opens them | links |
| Links to other apps, such as `zotero://` | **No**: marked, with the reason in a tooltip | links |
| `[[## text]]`, `[[^^ text]]` | Not applicable: search in the editor | None |

## Embeds

| Syntax | Shown | Test |
|---|---|---|
| `![[Note]]`, `![[Note#Heading]]`, `![[Note#^id]]` | Yes | an embed shows one block… |
| Images: avif, bmp, gif, jpeg, jpg, png, svg, webp | Yes | embeds and images |
| Image size `\|100`, `\|640x480`, `![250](url)` | Yes | embeds and images |
| `![[image.png#invert]]` | Yes, inverted in dark mode | embeds and images |
| Images from the web, `https:` | Yes | embeds and images |
| Images from the web, `http:` | **No**: shown as a link, so that a note cannot send requests to devices in your network | embeds and images |
| Audio: flac, m4a, mp3, ogg, wav, webm, 3gp | Yes, if the browser can play it. A `.webm` file opens in the video player. | a sound, a video and a PDF… |
| Video: mkv, mov, mp4, ogv, webm | Yes, if the browser can play it | a sound, a video and a PDF… |
| PDF, with `#page=3` and `#height=400` | Yes | embeds and images |
| Web pages in `<iframe>`, YouTube, posts | **No**: shown as a link. Nothing from another site runs in the page. | embeds and images |
| Canvas | **No**: a link, and "Open in Obsidian" | None |
| Bases (`.base`) | **No** | None |

## Properties

| Syntax | Shown | Test |
|---|---|---|
| Text, list, number, checkbox, date, date and time | Yes. The type comes from the value, because `.obsidian/types.json` is not read. | every type of property… |
| Empty value | Yes, as "empty" | every type of property… |
| Links and web addresses in a property | Yes | Browser |
| Properties as JSON | Yes | every type of property… |
| `tags` | Yes | every type of property… |
| `aliases` | Yes, the search finds them. `[[Alias]]` alone does not link, as in Obsidian. | an alias finds its note… |
| `cssclasses` | **No**: shown as a property, because snippets are not loaded | None |
| `tag`, `alias`, `cssclass` | Not applicable: Obsidian removed them | None |
| Broken YAML | The note shows, with a message | bad properties give… |
| Link from a date to the daily note | **No** | None |

## Tags

| Syntax | Works | Test |
|---|---|---|
| `#tag`, `#nested/tag`, emoji, `_`, `-` | Yes | every type of property… |
| Upper and lower case are the same tag | Yes | every type of property… |
| `#123` is not a tag | Yes | properties keep their types… |
