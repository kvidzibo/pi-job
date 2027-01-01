# pi-job

Run long commands in the background and wake the [Pi](https://pi.dev) agent when
they finish. The agent keeps working or ends its turn instead of sleeping and
polling, so you can still talk to it while a build runs.

## Install

Requires Linux or macOS, Node.js 22.19+ and Pi 1.10.0+. Not yet tested on macOS.

```sh
pi install npm:@kvidzibo/pi-job
```

Start a new session or run `/reload`. Sessions opened before version 0.8.0 need a
restart for jobs to keep CPU limits.

## Usage

Ask Pi to run something slow. The extension tells the agent how to start it:

```sh
pi-job run --description TEXT [--timeout MINUTES] COMMAND
pi-job cancel ID
```

`pi-job` stands for the packaged script shown to the agent, so nothing is
added to your PATH. `run` returns a job ID and log path immediately. The command
keeps the directory, environment, `nice` level and, on Linux, CPU affinity it was
started from, so limits set in Pi's `shellCommandPrefix` apply. Pass the description
and the command as separate single-quoted arguments: the job's own shell handles
pipes, `&&` and variables. Whatever it leaves running in the background is
stopped when it exits, except daemons that start their own session. On macOS,
that also applies to background jobs started with `set -m`.

The description tells you what the job is for. It is cut to 20 words when the job
starts. Change the limit in `/pi-job` → **Description limit (words)**, or choose
**Off** to go back to jobs without descriptions. The agent's instructions follow
the setting from its next run.

Pi shows the description and command in the chat. Values of environment variables
that look like secrets (`*TOKEN*`, `*KEY*` and so on) are replaced with the
variable's name.

In the chat, a success shows its description and last log line. Other results and
reminders also show the command, up to five log lines and the log path, which opens
with a click in terminals that support links. Ctrl+O shows everything the message
keeps.

When a job ends, the agent gets its exit status, duration, log path and last log
lines. The last line can have up to 4,000 characters, the others 300. The report
says when earlier output was left out. An idle agent starts a new turn. A busy
one sees the result after its current tool calls. If Pi fails to start the turn,
pi-job sends the result again after 5 seconds, then waits longer after each
failure, up to 5 minutes.

If a job produces no output for **20 minutes**, Pi wakes the agent with the
elapsed time and latest log lines so it can check whether the job is stuck.
Both stdout and stderr reset the timer. The agent gets only one reminder until
more output arrives. A reminder doesn't stop the job or change its time limit.

Set the interval in `/pi-job` → **Silence reminder (minutes)**, or choose **Off**.
This also applies to jobs already running.

- **Esc** stops the agent, not its jobs. Results that were waiting for the
  aborted turn are added to the chat without restarting the agent.
- **`/reload`** keeps jobs running.
- **Leaving the session** with `/new`, `/resume`, `/fork`, `/clone` or `/import`
  stops them. In the terminal UI, Pi names the running jobs and asks first.
- **Quitting Pi** stops them without asking and prints a line for each one.
- Either way, each stopped job is recorded in the chat, so the agent knows when you
  resume. If Pi itself is killed with `SIGKILL`, its jobs keep running without a time limit.
- **Cancelling** and the **time limit** also stop the job's child processes,
  with `SIGTERM` first and `SIGKILL` after 3 seconds.

Logs are saved in `~/.local/state/pi-job/`, readable only by you, and survive
quitting and reboots. Each time you open a session, it gets a new folder named
after its ID. When a session starts, Pi deletes folders older than 14 days, except
those of sessions still running. `pi-job.log` in the same folder lists wake-ups
that failed and, for jobs that were unreported when the session closed, whether
they were recorded.

Jobs run with your permissions.

## Bottom bar

`◷ 7  32:35  ✔ 3  ✘ 1  ⚠ 1` means the session has had seven jobs, running ones
included, with a combined duration of 32:35. Three completed, one failed and one
was cancelled or reached its time limit. The clock is highlighted while a job
runs. Jobs that ran at the same time each count in full. The bar appears with
the session's first job.

To change it, open `/pi-job` → **Bottom bar**. Select a row with ↑/↓, choose
**Off**, **Short** or **Long** with ←/→, and move it with Alt+↑/↓ or -/+. The
footer previews your changes. Enter saves them, Esc discards them. Turn every
row off to hide the bar.

## Job cards

Each running job has a card above the prompt with its description, command,
running time and latest log line. After a minute without output, it also shows for
how long the job has been silent. The card stays after the agent ends its turn and
disappears when the job ends.

In Pi's fullscreen mode, click **Log** to read the job's log inside Pi, or
**Cancel** and then **Confirm cancel** to stop the job. A double click doesn't
confirm. Terminals narrower than 53 columns have no **Log** button.

At most two cards show at a time, or one in a short terminal. Click **+N more
running** to open the job list.

## Job list

Run `/pi-job list`, or click the bottom bar in Pi's fullscreen mode, to list the
session's jobs in place of the prompt. Running jobs come first, then the newest.
Below them are the selected job's command and last log lines. Click the bar again
to close the list. The cards are hidden while it's open.

| Key | In the list | In a log |
| --- | --- | --- |
| ↑ ↓ PgUp PgDn Home End | Select a job | Scroll |
| Enter | Open the log | |
| X twice within 5 seconds | Cancel the job | Cancel the job |
| Esc | Close | Go back, or close a log opened from a card |

A log follows new output until you scroll up, and again once you scroll back to the
end. It shows at most the last 1 MB.

In fullscreen mode you can also click a job to select it, click it again to open its
log, and scroll with the mouse wheel. `/pi-job cancel ID` cancels a job without the
list.

## Settings

`/pi-job` opens the settings, saved in `pi-job.json` in Pi's agent directory:

| Setting | Default | |
| --- | --- | --- |
| `timeoutMinutes` | 60 | Used when a job sets no limit of its own |
| `quietMinutes` | 20 | Minutes without output before a reminder; 0 disables reminders |
| `logLines` | 20 | How much of the log the agent sees in reminders and results |
| `descriptionWords` | 20 | The most words in a new job's description; 0 turns descriptions off |
| `bottomBar` | every item `"short"` | Items in order, such as `{ "id": "failed", "format": "long" }` |

## Other extensions

An extension that acts when the agent finishes, such as a completion sound, can
ask whether a job will wake it again. This is the same query as in
[pi-delegate](https://github.com/kvidzibo/pi-delegate):

```ts
let busy = false;
pi.events.emit("delegate:query-busy", { reply: (value: boolean) => { busy ||= value; } });
```

The reply is synchronous. It is `true` while jobs run and until the agent has
received their results. While a job runs, pi-job also passes `"job"` as a second
argument, so a tab indicator can tell a running job from a working agent.

pi-job is off in print mode and in child agents (`PI_SUBAGENT_DEPTH` of 1 or
more), which exit with their turn.

## Development

```sh
npm ci --ignore-scripts
npm run check
npm test
```

## Publishing

Pushes to `main` run the tests on Node 22 and 24, then publish to npm with
provenance if the version is new. To release, bump `package.json` and
`package-lock.json` together in a PR.

One-time setup: publish the first version by hand, then configure
[npm trusted publishing](https://docs.npmjs.com/trusted-publishers/) for
repository `kvidzibo/pi-job`, workflow `publish.yml`, no environment.
