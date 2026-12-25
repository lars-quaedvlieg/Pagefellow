# Changelog

What changed in each version of Pagefellow. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## 0.1.0 - Unreleased

The first public version.

### Added

- Pages as Markdown files in a folder, edited in the browser as rendered text (a live preview on
  CodeMirror 6): math, tables, columns, code, Mermaid diagrams, pseudocode, images, Plotly figures, PDFs,
  video, sound and other files; pages inside pages; page properties in YAML front matter; an outline of
  each page; find in the page and search across pages.
- Autosave that merges changes made elsewhere (an agent, another device, an editor on the files) into the
  page while you type.
- The history of every change in the content folder's git, one commit per editing session; a page's
  versions, compared and restored.
- A trash: a deleted page (with the pages inside it and their comments) waits there 7 days, to be restored, deleted
  for good or emptied; Move to trash happens at once, with Undo.
- Comments on a passage, with replies and branches, and pictures and files attached; suggested changes to
  accept or reject; an inbox of every thread.
- Live blocks (connectors): built-in ones for the machine (`machine-status`, `machine-chart`), systemd services
  (`services`), a git repository (`git`) and files of numbers that grow (`metrics`); new ones as Python
  files in the content folder, each run in a process of its own.
- A live block's settings while you write it: typing its name after ``` (or picking it from the "/" menu)
  shows each key, what it takes, its default and what it's for; inside the block, the keys not set yet.
- Sources and citations with Pandoc's syntax, references under each page.
- An MCP server for agents on the same machine, with their changes attributed to them; pages can be locked
  for agents; explainers (an agent's interactive HTML page, sandboxed in the page).
- An installable app that works offline: pages, comments and edits made offline are sent later. In an Android phone's
  Share menu: links, text, pictures and files from other apps go to a page as a comment.
- Optional: `@agent` in comments, run by Claude Code on the machine (`PAGEFELLOW_AGENTS`), or by another program
  through a small interface (`PAGEFELLOW_AGENT_PROGRAM`). Asking again while it works steers the agent at work,
  also after its answer while a job it left running goes on: one agent per branch. The person's MCP servers are
  off unless an ask switches them on (the comment box's menu, or a default in Settings), to save tokens; "Read only"
  leaves out their tools that send, change or delete. One may run on another machine, over SSH: the menu says which,
  and whether it answers now.
- Scheduled tasks: asks of `@agent` that come by themselves, once or on a cron schedule, each in a new thread
  on its page; set up by asking an agent (its MCP tools), listed in "Scheduled". Each can have MCP servers of its
  own, only to read with unless the person says otherwise.
- Optional: a sign-in, to open Pagefellow to other devices and share pages and folders with guests, each
  share with its own settings (`PAGEFELLOW_SIGNIN`; Cloudflare Access ships, and the interface takes others).
- Optional: voice recordings written down by speech models on the machine, and written up by Claude
  (`PAGEFELLOW_SPEECH`, `PAGEFELLOW_WRITE_UP`); a "Record" shortcut on the installed app, which opens it recording;
  dictation into comment and reply boxes, by the same models, with nothing of it kept.
- Optional: notifications on the person's devices when an agent answers, a guest writes or an ask fails, while
  Pagefellow isn't open there (Web Push; `PAGEFELLOW_PUSH_KEY`).
- An example of running it with systemd user services, a dev hub beside the live one, and a deploy script
  (`deploy/`), and one script that runs every check (`deploy/check.sh`).
