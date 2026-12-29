# System status tab and alerts

Status: ready-for-agent. Delivery: PR 2 of 3.

## Problem Statement

Sometimes the orchestrator or another process is not running, and I only find out when a post fails to go out. Nothing in Postiz tells me what is running, when it last checked for work, when it will check again, or why something failed. That makes it feel flaky.

## Solution

A **Status** tab in Settings shows each part of the system with a green or red state, a plain-English reason, and last and next check times. The backend also checks in the background, restarts a stopped background loop, and alerts workspace admins when something breaks or a post is overdue.

## User Stories

1. As a workspace admin, I want a Status tab in Settings, so that I can see whether Postiz is healthy in one place.
2. As a workspace admin, I want one overall line at the top, so that I know at a glance whether anything needs attention.
3. As a workspace admin, I want to see whether the database, Redis and Temporal are reachable, so that I know which service is down.
4. As a workspace admin, I want to see whether the orchestrator is connected and when it was last seen, so that I know whether anything can publish.
5. As a workspace admin, I want to know if the worker for one of my connected platforms is missing, so that I can explain why only that platform fails.
6. As a workspace admin, I want to see whether the pipeline scheduler is running, so that I know queued items will be picked up.
7. As a workspace admin, I want to see whether the missed-post check is running, so that I know late posts will be retried.
8. As a workspace admin, I want the last and next check time of each loop, so that I can tell a quiet system from a stuck one.
9. As a workspace admin, I want to see when a loop's last check failed and why, so that a loop that runs but does nothing is not shown as healthy.
10. As a workspace admin, I want the last published post, so that I can confirm publishing works.
11. As a workspace admin, I want the next post due and its time, so that I know what to expect.
12. As a workspace admin, I want a list of overdue posts, so that I can act on them.
13. As a workspace admin, I want an overdue post to say when its channel needs reconnecting or is disabled, so that I know the fix.
14. As a workspace admin, I want recently failed posts with their reasons and a link to the error log, so that I can dig deeper.
15. As a workspace admin, I want every red row to explain the problem and what to do in plain English, so that I do not need Temporal knowledge.
16. As a workspace admin, I want the tab to refresh itself while open, so that I can watch a recovery.
17. As a workspace admin, I want one failing check not to break the others, so that the page is most useful when things are broken.
18. As a workspace admin, I want a clear message when the backend cannot be reached, so that the tab does not just spin.
19. As a workspace admin, I want a stopped loop to be restarted automatically, so that a failed start at boot does not stop my posts.
20. As the installation owner, I want a Restart button on each loop, so that I can restart one that is running but stuck.
21. As a workspace admin, I want an alert when a check has failed for 5 minutes, so that short blips do not bother me.
22. As a workspace admin, I want an alert when a post is 15 minutes overdue, so that I hear about it before my audience notices.
23. As a workspace admin, I want one alert per problem and one when it recovers, so that I am not flooded.
24. As a workspace admin, I want alerts by email as well as in the app, so that I hear about problems when I am not in Postiz.
25. As a workspace admin, I want alert emails to work while the orchestrator is down, so that they arrive when I need them most.
26. As a workspace member without admin rights, I want not to receive system alerts, so that I am not worried by things I cannot fix.
27. As a user who turned off failure emails, I want that respected, so that my preferences hold.
28. As an installation owner, I want no addresses, credentials or other workspaces' posts shown, so that the tab is safe on a shared install.

## Implementation Decisions

### Access

- New Settings tab, shown and allowed for the same workspace roles as Clean up (admin and superadmin), checked in the controller.
- System rows are the same for every workspace. Post rows are limited to the caller's workspace.
- The Restart button affects the whole install, so it is limited to users with the install-wide super admin flag. The workspace superadmin role is not enough: anyone who creates a workspace gets it.

### Checks

- A new status controller and service, with a repository for the post queries, following the usual layers. Prisma only.
- Every check has its own short timeout and is caught on its own. The endpoint always answers with a full list of rows.
- Each row carries: a stable key, a state (ok, problem, or unknown when it could not be determined), a plain-English reason, and optional last and next times. Raw errors, hostnames and connection strings are logged, never returned.
- **Database, Redis, Temporal:** a cheap round trip to each.
- **Orchestrator:** asks Temporal which workers are polling the main queue and when they last did. A worker counts as gone when none has polled within 2 minutes, since an idle worker polls about once a minute. The same check runs for the queue of each platform connected in the workspace.
- **Loops:** each of the two existing long-running workflows is described through Temporal. Not running is a problem. Last check, last failure and next check come from the recent end of its history: the last finished activity and the pending timer. Just after a loop starts a fresh history, the run's start time is used.
- **A scheduler check that fails is swallowed by the workflow,** so the row reads the failed activity from history instead of trusting that the workflow is running.
- **Loops disabled by configuration.** Background loops start only when the cron setting is on. When it is off, the rows say so and name the setting. Automatic restart, alerts and the Restart button are off for them, so the setting is never overridden.
- **When Temporal is down,** the orchestrator and loop rows are unknown with "waiting for Temporal", so one cause is not reported as four problems.
- **No workflow or activity is changed.** Everything is read from outside, which respects the rule that published workflows cannot be edited.

### Posts

- **Last published** and **next due** use top-level posts. Next due includes queued pipeline items, on the slot the calendar already projects for them.
- **Overdue** is a top-level post still queued more than 15 minutes after its publish date, not recurring, and from the last 2 days. Two days matches the window of the missed-post check: older posts are never retried, and including them would alert on old history at the first run.
- Overdue posts on a channel that is disabled or needs reconnecting are listed with that reason.
- **Recently failed** shows the latest few from the last 7 days with the existing curated error text, and links to the error log.

### Background monitor

- Runs in the backend every minute, because the orchestrator cannot report its own failure. It uses the same service as the tab. It never throws.
- With several backend copies, a short Redis lock lets only one run at a time.
- Problem state (first seen, alerted) is kept in Redis so a backend restart does not repeat alerts. If Redis is down, the monitor keeps the state in memory.
- **Restart.** When a loop is not running, Temporal and the orchestrator are healthy, and loops are enabled, the monitor starts it again. This reuses the existing boot-time start, which already tolerates a loop that is running.
- **The Restart button** ends the current run and starts a new one. The confirmation says that posts already in progress are not affected.
- A crashed orchestrator cannot be restarted from here. The row says to restart the container.

### Alerts

- System problems alert after 5 minutes of continuous failure; overdue posts as soon as they pass 15 minutes. One alert when a problem starts and one when it ends.
- Overdue posts found in the same run are combined into one alert per workspace.
- System alerts go to the admins of every workspace that has at least one active channel. Overdue alerts go to the admins of that post's workspace.
- **Email is sent directly from the backend.** The normal path goes through Temporal and the orchestrator, so it would fail exactly when needed. The direct path already exists for authentication emails. Without an email provider, alerts appear in the app only.
- Emails follow each user's failure-email preference, for recovery messages too.
- **Admin-only in-app notifications need one schema change.** Notifications belong to a whole workspace today, so every member would see an alert. An additive "admin only" flag, false by default, is added; existing rows and callers are unaffected. The in-app list and unread count include flagged rows only for admins. The public API's notification list never includes them.

### Frontend

- One component for the tab and one SWR hook using the shared fetch hook, refreshing every 30 seconds while open.
- Rows are grouped as Services, Background loops and Posts. State is shown with an icon and a word, not colour alone.
- Times are relative, with the exact local time on hover.
- Docker overlay: every new or changed file gets a matching copy line, including the backend app module if it changes.

## Testing Decisions

- Tests check what an admin sees: given this state of the system, these rows, alerts and restarts result.
- **Seam: the status service**, with Temporal, Redis, email and the repositories faked, as in the clean-up service spec. Cover:
  - all healthy; each service down on its own; a check that hangs
  - Temporal down makes dependent rows unknown and causes a single alert
  - no worker polling; a worker missing for one connected platform
  - a loop stopped, running but failing its checks, and disabled by configuration
  - no alert before 5 minutes, one after, none repeated, one on recovery
  - overdue posts alert once; recurring posts and posts older than 2 days do not
  - a stopped loop is restarted; a running or disabled one is not
  - alerts go to admins only and are sent without Temporal
- The existing spec for the boot-time loop start must keep passing.
- **Manual check on the local copy**, with the local services running and the cron setting turned on (it is not set locally today): stop the orchestrator, see the row turn red and an alert arrive; start it, see recovery. Terminate a loop and see it restart. Use the Restart button.
- This does not prove that real publishing to a platform works, and does not explain past failures.

## Out of Scope

- Alerts when the backend itself is down. That needs a monitor outside Postiz.
- Restarting the orchestrator, containers or databases from the app.
- Slack, webhook or push alerts, and configurable thresholds.
- Uptime history or charts.
- Checking that each platform's own API is up.
- Changing how posts are retried.

## Further Notes

- The two loops are started once when the backend boots, and a failed start is only logged. This is a plausible cause of some missed posts, not a confirmed one.
- The Docker setup already waits for Temporal before starting Postiz. That covers boot only, not a loop that stops later.
