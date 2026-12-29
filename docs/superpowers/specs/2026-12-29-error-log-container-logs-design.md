# Container logs in the error log

Status: ready-for-agent. Delivery: one PR, branched from the current `main`.

## Problem Statement

The error log only shows failed posts. When something else breaks (the orchestrator, Temporal, the database), I have to go to the server and read Docker logs by hand.

## Solution

A **Source** dropdown on the error log page. It starts on **Post errors**, which is today's view, and also lists each container in the Postiz stack. Picking a container shows its recent log lines, refreshed live, with an errors-only switch and a text search.

## User Stories

1. As the installation owner, I want to pick a container on the error log page, so that I can read its logs without using the server.
2. As the installation owner, I want the backend, orchestrator and frontend listed separately, so that I do not have to untangle one mixed log.
3. As the installation owner, I want to switch back to post errors in one step, so that the existing log stays the default.
4. As the installation owner, I want all lines shown first, so that I see what led up to an error.
5. As the installation owner, I want an errors-only switch and a text search, so that I can narrow a noisy log.
6. As the installation owner, I want logs to refresh by themselves and to be able to pause them, so that I can watch a problem or read in peace.
7. As the installation owner, I want secrets hidden, so that viewing a log does not leak credentials.
8. As a workspace admin without install-wide rights, I want the post error log to work as it does now, so that nothing changes for me.
9. As someone running an install without the Docker helper, I want the page to work as before, so that upgrading needs no action.
10. As the installation owner, I want a clear message when Docker cannot be reached, so that an empty log is not mistaken for a quiet one.
11. As the installation owner, I want lines that belong to none of the three Postiz processes listed under their own source, so that startup and migration problems are not lost.
12. As the installation owner, I want each line to show its time, so that I can match it to a failed post.
13. As the installation owner, I want the last lines kept on screen when a refresh fails, so that I do not lose what I was reading.
14. As the installation owner, I want only the Postiz stack listed, so that other containers on the server stay private.
15. As the installation owner, I want Postiz to have no way to control Docker, so that a flaw in Postiz does not hand over the server.
16. As the installation owner, I want the page to say that errors-only is a best guess, so that I do not rely on it to be complete.
17. As a member of a shared install, I want other workspaces' owners kept out of container logs, so that my data is not shown to them.

## Implementation Decisions

### Access

- Container logs need the install-wide `isSuperAdmin` user flag, checked in the backend on every container log endpoint. The workspace superadmin role is not enough: anyone who creates a workspace gets it.
- The page and the post error endpoints keep their current workspace admin check. Users without the flag do not see the Source dropdown and the frontend does not call the new endpoints.
- The endpoints are not added to the public API or MCP tools.

### Reaching Docker

- Postiz never gets the Docker socket. A `wollomatic/socket-proxy` container, pinned to a version, mounts it read-only.
- The proxy allows `GET` for exactly two paths: the container list and a container's logs. Inspect stays blocked because it returns environment variables. All other methods stay blocked.
- The proxy runs as root, because the socket belongs to root and the id of its group differs per server. It has a read-only filesystem and no extra privileges.
- The proxy publishes no port. It sits on its own internal network with only the `postiz` container, and accepts connections only from that container.
- A new optional environment variable holds the proxy address. When it is not set, the source list contains no containers and the dropdown is hidden.
- Requests use a short timeout and plain HTTP. No new dependency.

### Which containers

- Postiz finds its own container in the list by matching its hostname to a container ID, then keeps containers with the same Docker Compose project label.
- If it cannot find itself, it lists none and says container logs are unavailable. It never falls back to every container on the host.
- The log endpoint accepts a source key and resolves it against that filtered list. Anything else is refused, so other containers on the host cannot be read. Client input is never placed in the Docker path.

### Splitting the `postiz` container

- Its log is the output of `pm2 logs`, which starts each line with the process number and name, for example `0|backend | ...`. The split uses that prefix and then removes it.
- The dropdown shows Backend, Orchestrator, Frontend, and "Postiz startup and other" for lines without one of those prefixes, such as "Waiting for Temporal" and database migration output.

### Reading lines

- Each request reads the last 5,000 lines of the container with timestamps, then splits, hides secrets, filters, and returns the newest 500 matches. A quiet process sharing the `postiz` log can therefore show few lines.
- Docker sends either a framed stream (output and error output marked separately) or raw text for containers with a terminal, such as `temporal-admin-tools`. Both are handled.
- Terminal colour codes are removed. Lines are shown as text, never as HTML.
- **Errors only** keeps lines that contain a word such as error, fatal, panic or exception. Error output alone does not count, because some containers, Postgres included, write all their logs there. It is a best guess and the page says so.
- Search is a case-insensitive plain text match, not a regular expression.
- Nothing is stored in the database.

### Hiding secrets

- Done in the backend, before filtering, so that search cannot be used to confirm a hidden value.
- Replaces the values of Postiz's own environment variables whose names suggest a secret (key, secret, token, password), plus passwords inside its connection URLs. Very short values are skipped, as they would blank out ordinary text.
- Also replaces common formats: bearer tokens, JWTs, credentials inside URLs, and token or secret query parameters.
- This cannot catch everything. Access control is the main protection.

### Structure

- DTO, controller, service. The existing error log controller gains two endpoints: list sources and read a source. The Docker calls live in one new service; there is no repository because there is no database access.
- Docker errors are logged and returned as a plain "container logs are unavailable" message, without addresses.

### Frontend

- Source is the first filter, using the page's existing select style. Its choice is not remembered between visits.
- For a container, the channel, platform and date filters and the paging are replaced by Errors only, Search and Pause.
- Lines show time and text in the existing monospace style, newest first, matching the post error table.
- One SWR hook per endpoint, using the shared fetch hook. Logs refresh every 5 seconds unless paused.
- A failed refresh keeps the last lines on screen with a message.

### Rollout

- This repo's `docker-compose.yaml` gains the proxy, its network and the environment variable.
- Installs with their own compose file need the same block added by hand. The PR description includes it, ready to copy.
- The Docker overlay on `main` copies whole source folders. Check that every new file falls inside one of them, and add a `COPY` line for any that does not.

## Testing Decisions

- Tests check what the owner sees: given these Docker responses, these sources and lines result. They do not check how the service parses them.
- **Seam: the container log service**, with Docker's HTTP responses faked. Cover:
  - only containers from the same compose project are listed; none when Postiz cannot find itself
  - an unknown or foreign source is refused without a log request to Docker
  - the `postiz` log splits into its four sources and the prefix is removed
  - framed and raw streams; colour codes removed
  - secrets hidden, including when searched for
  - errors only, search, and the 500-line limit
  - proxy not configured, unreachable, and timing out
- **Controller spec:** a workspace superadmin without `isSuperAdmin` is refused; the post error endpoints behave as before.
- **Prior art:** the system status service spec, which fakes the services it depends on, and the existing error log controller spec.
- **Manual check:** run the full compose stack locally, switch between every source, pause and resume, stop the proxy and see the message. From the `postiz` container, confirm that the proxy refuses an inspect request and any `POST`.
- This does not prove that it works on the live server, or that every secret is hidden.

## Out of Scope

- Downloading logs, alerts on log lines, and restarting containers.
- Long-term history. Docker's logs are lost when a container is recreated, for example during an update.
- Installs that do not use Docker Compose.
- Logs from several servers.

## Further Notes

- `isSuperAdmin` is off by default. The installation owner's user needs it turned on in the database, or the dropdown will not appear.
