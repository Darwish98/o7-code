---
name: current-docs
description: Use before writing code against a library, framework or API you have not already seen used in this repository, or whose version is newer than you know well. Looks the current API up instead of relying on memory.
---

# Current docs, not memory

Model memory of a library is months or years old. A guessed API compiles in your head and fails in
the project. Before you use one:

1. **See how this repo already uses it.** Grep for the import. Existing usage beats any doc.
2. **Check the installed version**: `package.json` / lock file, `pip show <pkg>`, `go list -m <mod>`.
3. **Look up that version's API.**
   - If the Context7 tools are available (`mcp__context7__...`), resolve the library, then fetch the
     docs for the topic you need, for the installed version.
   - Otherwise read the package's own types or README in `node_modules/<pkg>/`, or `npm view <pkg>`.
4. **Choosing a new dependency or version?** Check it exists before you write it into a manifest:
   `npm view <pkg> versions --json` (or the ecosystem's equivalent). Never guess a version range.

If the docs and the code you were about to write disagree, the docs win. If they and the repo's
existing usage disagree, follow the repo and mention the difference in your reply.
