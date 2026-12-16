# claude-cloud-subagents

Sends jobs to isolated agents on Claude's cloud VMs and brings their reports back into your session. Each job runs as its own isolated cloud session, so several can work at once without touching your machine.

The plugin has two parts:

- **The skill** splits the work into jobs, launches them, and collects the reports.
- **The pane** lists the cloud sessions with their state, last tool call, and a link to each. It opens at the first launch, or with `/cloud-pane`.

![The cloud agents pane listing running and finished jobs](example.png)

Claude Code only. It does not work in Gemini, Codex, or claude.ai chat.

This is a hack: it launches each job through one Claude cloud scheduled task, which was not built for this. It is meant to last until Claude Code ships cloud subagents of its own.

Works as a sandbox. Each job runs on its own cloud VM, away from your machine. Agents follow least privilege: each gets only the tools and connectors it needs. Your session gets back a short report from each job, not its full session.

## Before you start

- **A Claude account with cloud sessions.** You must be signed in to Claude Code with a Claude account, not an API key.
- **GitHub connected to that account** at https://claude.ai/connect-github. Without it, the cloud VM cannot clone a private repo.
- **Pushed branches.** The VM clones from GitHub, so local commits that are not pushed are not there.
- **Secrets in your cloud environment**, set at https://claude.ai/code. Nothing from your machine carries over: no `~/.claude`, no local MCP servers, no local environment variables. Have multiple environments for different sub-agents.
  - **Prefer network secrets.** In the environment's settings, add a secret per host (for example `api.example.com`). A proxy adds it to requests for that host, so the model never holds the token and it cannot end up in a prompt or a run log. Use an environment variable only for a tool that cannot work this way.

## What to expect

- Each launch starts a real cloud session on your account and counts against your usage.
- The first run creates one disabled scheduled task named `cloud-agent`. Every job launches from it. You can delete it only at https://claude.ai/code/routines.
- While a job runs, the pane reads its log every 15 seconds and starts a turn in your session when the job reports something or finishes. When no job is running, it makes no calls.
- A read-only job that only reads files gets no `Bash`, `Edit` or `Write`, so it cannot change files or push. A read-only job that must run commands keeps `Bash`, and then read-only is a request, not a guarantee.
- A job gets no connectors unless it needs one, and then only that one. It gets every tool of that connector unless single tools are hidden.
- A job that reads web pages reaches only the hosts that its environment allows. Web search works in the `Default` environment.
- Cloud agents load the target repo's `CLAUDE.md` and `.claude/skills/`. A job that is given the `Skill` tool also gets the skills turned on for your Claude account or organization.

## Use

Ask for it in plain words, or invoke `/cloud-agents`:

```
Run these three checks as cloud agents and report back: ...
```

See [`SKILL.md`](skills/cloud-agents/SKILL.md) for the full procedure.

## Limits

1. Cost: cloud agents are not more expensive than local subagents in most cases.
   - A local subagent loads every tool, MCP server and skill your session has connected
     before it starts. A cloud agent loads only the tools its job needs.
   - A cloud agent costs more in your own session: launching it and reading its log are
     extra calls, while a local subagent just hands its report back.
   - So cloud costs more only when you have few tools connected or your session is very long.
   - Either way, a cheaper model for the job cuts the cost.
2. Race: every job launches from the same scheduled task, so do not launch from several local sessions at the same time.
3. One environment per job: a job that must "research a site on the web, then call an API with what it found" should be split into two jobs.
4. Cleanup: finished cloud sessions are not deleted for you. Delete them by hand at https://claude.ai/code.
5. Report length: a report is trimmed to 1,800 characters, because Claude cuts `get_run_log` output at 2,000. When a report is longer, the main agent asks the job for the rest. 
   - The main agent never sees the cloud agent's full session, only its report. Built-in local subagents work the same way.
6. Approval: a job that edits, uses a connector, or runs outside `Default` needs your yes. The model asks for it and the plugin trusts the model

## Installation

In Claude Code:

```bash
/plugin marketplace add gytelio/claude-cloud-subagents
/plugin install cloud-agents@claude-cloud-subagents
```
