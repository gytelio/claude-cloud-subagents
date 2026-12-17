# claude-cloud-subagents

Run Claude Code subagents in the cloud. Hand off jobs to isolated agents on Claude's cloud VMs, keep working, and get a short report back from each one in your session.

![Three cloud agents running in parallel and reporting back](example.png)

```bash
/plugin marketplace add gytelio/claude-cloud-subagents
/plugin install cloud-agents@claude-cloud-subagents
```

## Why

Local subagents run on your machine, share your files, and load every tool and MCP server your session has. Cloud agents don't:

- **Parallel without the mess.** Each job gets its own VM, so five jobs can run at once without touching your files or each other.
- **Sandboxed by default.** A job gets only the tools and the one connector it needs. A read-only job gets no `Bash`, `Edit` or `Write`.
- **Your context stays clean.** You get a short report from each job, not its full session.
- **Your laptop is free.** Close the lid and the jobs keep running.

## Example

```
Run these as cloud agents and report back:
1. Review the auth module on main for security issues
2. Check which of our npm dependencies have known CVEs
3. Research how Stripe and Paddle handle EU VAT for SaaS
```

Claude splits the work into jobs, shows you each job's tools and environment, asks for a yes where a job edits or uses a connector, and launches them. A pane lists the running sessions with their state, last tool call, and a link to each. When a job finishes, its report lands in your session:

```
[job 2 · done] 3 of 41 dependencies have open CVEs:
- lodash 4.17.20: CVE-2021-23337 (high), fixed in 4.17.21
- ...
```

Ask in plain words, or run `/cloud-agents`. Open the pane any time with `/cloud-pane`.

## Before you start

- **A Claude account with cloud sessions.** Sign in to Claude Code with a Claude account, not an API key.
- **GitHub connected** at https://claude.ai/connect-github, for jobs that need a private repo.
- **Secrets in your cloud environment**, set at https://claude.ai/code. Nothing from your machine carries over: no `~/.claude`, no local MCP servers, no local environment variables. Use separate environments for different kinds of jobs.
  - **Prefer network secrets.** Add a secret per host (e.g. `api.example.com`). A proxy adds it to requests for that host, so the model never sees the token. Use an environment variable only for a tool that can't work this way.

## How it works

- Each launch starts a real cloud session on your account and counts against your usage.
- The first run creates one disabled scheduled task named `cloud-agent`. Every job launches from it. You can delete it at https://claude.ai/code/routines.
- While a job runs, the pane reads its log every 15 seconds and starts a turn in your session when the job reports or finishes. With no job running, it makes no calls.
- A read-only job that must run commands keeps `Bash`, and then read-only is a request, not a guarantee.
- A connector gives the job all of its tools unless you hide some.
- Web access is limited to the hosts the job's environment allows. Web search works in `Default`.
- Cloud agents load the target repo's `CLAUDE.md` and `.claude/skills/`. A job given the `Skill` tool also gets the skills turned on for your account or organization.

Full procedure: [`SKILL.md`](skills/cloud-agents/SKILL.md).

## Cost

Usually no more than local subagents. A local subagent loads every tool, MCP server and skill your session has; a cloud agent loads only what its job needs. Launching and polling add a few calls to your own session, so cloud costs more only when you have few tools connected or a very long session. A cheaper model for the job cuts cost either way.

## Limits

This launches jobs through a Claude cloud scheduled task, which wasn't built for this. It's meant to last until Claude Code ships cloud subagents of its own.

- **One launcher at a time.** All jobs launch from the same scheduled task, so don't launch from several local sessions at once.
- **One environment per job.** "Research a site, then call an API with the result" should be two jobs.
- **No auto-cleanup.** Delete finished cloud sessions at https://claude.ai/code.
- **Reports are capped at 1,800 characters**, because `get_run_log` output is cut at 2,000. For longer reports the main agent asks the job for the rest.
- **Approvals rely on the model.** A job that edits, uses a connector, or runs outside `Default` needs your yes. The model asks; the plugin trusts it.

Claude Code only. It does not work in Gemini, Codex, or claude.ai chat.

## License

See [LICENSE](LICENSE).
