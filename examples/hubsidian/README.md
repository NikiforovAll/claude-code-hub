# Hubsidian

Hubsidian shows a folder of notes beside a Claude Code session. The agent writes the notes. You read them, follow the links, and comment on the text. The notes are plain Markdown files in the format of [Obsidian](https://obsidian.md), and Hubsidian never changes them. Two skills come with it: one for notes, and one for a wiki that grows with your sources. It is a separate project: the makers of Obsidian did not make it and do not support it.

Run this in the session that needs the notes:

```bash
claude-code-hub ext install hubsidian --scope session
```

- [Guide](https://nikiforovall.blog/claude-code-hub/extensibility/examples/hubsidian/): install, vaults, search, keys, and each feature with an example
- [SYNTAX.md](SYNTAX.md): the full list of Obsidian's syntax, with what works and what does not
