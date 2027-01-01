# Obsidian syntax in Hubsidian

This is the full list, for a reader who knows Obsidian. The [guide](https://nikiforovall.blog/claude-code-hub/extensibility/examples/hubsidian/) explains the features with examples.

The tables list the syntax in [Obsidian's help](https://obsidian.md/help) for editing and formatting, links, properties, tags, search and Bases, and say what Hubsidian does with it. "Test" is the name of the test in `test/`. "Browser" means that it was checked in Chrome and has no test in this folder.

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
| HTML | Yes, sanitized. No script, form or frame. In `style`, only `color`, `background-color`, `text-align`, `font-weight`, `font-style`, `text-decoration`, `width` and `max-width` work. | Browser |
| `query` search block | Yes, with the operators of the search box, up to 50 notes, one line for each. A page runs at most 20 of them. A block that uses more, such as `OR` or `line:`, says so. | a query block knows… ; drawing: Browser |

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
| Links to and from the note, and lines that name it without a link | Yes, below the note. A name of one letter does not count. | mentions are…; the list: Browser |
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
| Canvas | **No**: a link, and "Open in Obsidian" | Browser |
| Bases: `![[File.base]]`, `![[File.base#View]]` | Yes, as a table. See “Bases”. | Browser |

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

## Bases

A base is a `.base` file, or a `base` code block in a note. A part that Hubsidian does not know gives a message in place of a wrong table.

| Syntax | Works | Test |
|---|---|---|
| Table view, several views, `order`, `displayName`, `limit` | Yes | columns have the names… |
| `filters` with `and`, `or`, `not`, for the base and for a view | Yes | filters join with and, or… |
| `sort`, also by several properties | Yes. A click on a column name sorts too, and changes nothing in the file. | sorts by the type… |
| `+ - * / %`, comparisons, `!`, `&&`, `\|\|`, dates and durations | Yes | the operators and functions… |
| `file.` properties, `note.` properties, `this` | Yes | `this` is the note… |
| `if`, `now`, `today`, `date`, `duration`, `number`, `list`, `min`, `max`, `link`, `file` | Yes | the operators and functions… |
| `hasTag`, `hasLink`, `hasProperty`, `inFolder`, `linksTo`, `asFile`, `asLink` | Yes | the operators and functions… |
| `contains`, `containsAll`, `containsAny`, `isEmpty`, `isTruthy`, `isType`, `startsWith`, `endsWith`, `lower`, `title`, `trim`, `toString`, `join`, `keys`, `abs`, `ceil`, `floor`, `round`, `toFixed`, `date()`, `time()` | Yes | the operators and functions… |
| Other functions, such as `filter`, `map`, `matches`, `format`, `replace` | **No**: a message | what is not supported… |
| `formulas` | **No**: a message, and the other columns show | what is not supported… |
| `groupBy`, and `groupOrder` with `null` for files without a value | Yes. A list is one value. A click on a column name sorts inside each group. | groups the rows… |
| `summaries` | **No**: a message | what is not supported… |
| Cards, list, map and other views | **No**: a message | what is not supported… |

A table shows 200 files, and “Show more” gives up to 5,000. A page shows at most 10 tables. A `base` block that is too long, about 10,000 characters, or fewer when they are not Latin letters, gives a message: save it as a `.base` file.

## Tags

| Syntax | Works | Test |
|---|---|---|
| `#tag`, `#nested/tag`, emoji, `_`, `-` | Yes | every type of property… |
| Upper and lower case are the same tag | Yes | every type of property… |
| All tags with their number of notes, nested | Yes, under "Tags" above the list | tags are nested… |
| `#123` is not a tag | Yes | properties keep their types… |

## Search box

| Syntax | Works | Test |
|---|---|---|
| Words: a note must have all of them | Yes | search needs every word… |
| `"exact phrase"`, `-word`, `tag:`, `path:`, `[property:value]`, also with `-` before them | Yes | search operators |
| The first letters of words, `dn` for "Daily notes", in names and aliases | Yes | a loose match starts words… |
| `OR`, `( )`, `/regex/`, `file:`, `content:`, `line:`, `block:`, `section:`, `task:`, `[property]` | **No**: searched as text | search operators |
