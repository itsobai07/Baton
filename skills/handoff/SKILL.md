---
name: handoff
description: Keep a handoff file so another coding agent (Claude Code, Codex, Kimi Code, Gemini CLI, Cursor) or a later session can continue this task without re-explaining. Use when the user asks to start, update or resume a handoff, says they will switch agents, when .agents/handoff/HANDOFF.md exists, or when a baton hook asks you to update it.
---

# Handoff

The task's state lives in `.agents/handoff/` at the repository root:

- `HANDOFF.md` — shared state: Goal, Done, Decisions, Next step, Open questions.
- `claude.md`, `codex.md`, `kimi.md`, `gemini.md`, `cursor.md` — one per agent, holding only what differs for that agent.

## Starting (the folder does not exist)

1. Run `node scripts/handoff.js init` (the script is in this skill's folder) from the repository. It creates the folder from templates and never overwrites.
2. Fill in `HANDOFF.md` from the conversation so far.
3. In each agent file, fill in "For this task": the tools, MCP servers and permissions this task relied on, and what that agent should use in their place. Leave a line empty if you do not know; do not guess another agent's features.

## Resuming (the folder exists)

Read `HANDOFF.md` and the file named after you before doing anything else. Start from **Next step**. Do not retry anything listed under **Decisions** as rejected unless the user asks.

A handoff belongs to one project folder, and the briefing's first line names it. If the user asks to resume and this folder has no handoff, or they mean a different project than the one named, do not start a new handoff: run `node scripts/handoff.js list` and tell them which folder to open.

If the briefing includes a **Repository state** section marked `STALE`, the last session was cut off before it updated the handoff. Read the listed files, trust the code where it disagrees with `HANDOFF.md`, and bring `HANDOFF.md` up to date before starting new work.

If it includes a **Cut off mid-task** section, that is the user's last request, and the session working on it ended before it was finished. Find out from the listed changes how far it got, tell the user in one sentence, and continue from there.

## While working

Update `HANDOFF.md` in the same turn as any code change. The session can end without warning at a usage limit, so the file must be right at the end of every turn, not just the last one.

- **Done**: only what is finished and checked. Say how it was checked.
- **Decisions**: what was tried and rejected, and why, in one line each.
- **Next step**: one concrete action a different agent could start on cold.
- Keep the file under 60 lines. Replace old detail; do not append a log.
- Touch the agent files only when the tooling the task depends on changes.

## Status, list and export

These commands use the same script as `init` and run from the repository.

- The user asks which handoffs exist, or which project a handoff is for: run `node scripts/handoff.js list` and report what it prints.
- The user asks for the handoff status, or whether it is safe to switch: run `node scripts/handoff.js status` and report what it prints.
- The user wants to continue in a chat app that cannot read the repository (ChatGPT, Claude.ai): bring `HANDOFF.md` up to date, run `node scripts/handoff.js export`, and give them the output in one code block to paste.

## Telling a client

The user wants to update someone who does not read code (a client, a boss, a friend):

1. Bring `HANDOFF.md` up to date, then run `node scripts/handoff.js tell`. The first time, it creates `.agents/handoff/people.md`.
2. Fill that file in from `HANDOFF.md`, headings included, in the language the reader speaks. Say what they will notice, not how it was made. Promise nothing the handoff does not say is done. Under the last heading, list only what the user really needs from them.
3. Run `tell` again and reword whatever it refuses. Give the user its output in one code block to paste. Do not send it yourself.

## Finishing

When the task is complete and the user confirms, delete `.agents/handoff/`. A leftover handoff will be fed to the next session as if the task were still open.
