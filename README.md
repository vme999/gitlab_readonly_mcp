# GitLab Readonly MCP

A local MCP server for querying GitLab through its REST API. It runs over standard input and output and exposes 37 read tools. It supports GitLab.com and self-managed GitLab instances with API v4.

## Setup

Use Node.js 20 or later and a GitLab personal access token with the `read_api` scope. The token retains its GitLab project and group permissions.

Add this entry to your Codex configuration and set `GITLAB_TOKEN` to your PAT. Keep the configuration containing your token private.

```toml
[mcp_servers.gitlab_readonly_mcp]
command = "npx"
args = ["-y", "@vme999/gitlab_readonly_mcp@latest"]
startup_timeout_sec = 60

[mcp_servers.gitlab_readonly_mcp.env]
GITLAB_URL = "https://gitlab.example.com"
GITLAB_TOKEN = "your-read-api-token"
```

The `@latest` tag selects the current npm release when the MCP server starts. Restart the server to pick up a new release.

For other MCP clients, use the same command, argument list, and environment variables. If a desktop client cannot find `npx`, set the command to its absolute path.

## Tools

Every tool name below has a `gitlab_` prefix.

| Area | Tools |
| --- | --- |
| Projects and groups | `list_projects`, `get_project`, `get_users`, `list_groups`, `get_group` |
| Repository | `list_tree`, `get_file`, `get_files`, `search_code`, `list_branches`, `list_commits`, `get_commit`, `compare`, `get_blame` |
| Merge requests | `list_mrs`, `get_mr`, `mr_changes`, `list_mr_commits`, `list_mr_discussions`, `list_mr_notes`, `list_draft_notes`, `list_mr_pipelines` |
| Approvals | `get_mr_approvals`, `list_mr_approval_rules`, `get_project_approvals`, `list_project_approval_rules` |
| Issues | `list_issues`, `get_issue` |
| CI/CD | `list_pipelines`, `get_pipeline`, `get_job_log`, `list_variables`, `list_group_variables` |
| Tags and releases | `list_tags`, `get_tag`, `list_releases`, `get_release` |

Use a project or group ID, full namespace path, or web URL from the configured GitLab instance. For example, `https://gitlab.example.com/groups/team/sub/-/settings/general` resolves to the group `team/sub`. Issue and merge request tools take project-local IIDs, the numbers after `#` and `!`. List tools return `next_page` when another page is available. Batch file reads accept up to eight files at one ref and return errors per file.

GitLab API calls use GET. `get_project` and `get_group` return selected metadata and settings, excluding runner registration tokens and import URLs. Use `list_projects` with `group_id` for a group's projects. CI/CD variable tools omit variable values. Repository content and job logs can still contain secrets. Some GitLab instances only search the default branch. Access to individual endpoints depends on GitLab version, plan, and permissions.

### Reading large diffs

`mr_changes`, `get_commit` with `include_diff: true`, and `compare` share up to 48,000 UTF-16 code units of patch text across files per response, with a maximum of 12,000 per file.

1. Follow `next_page` for more files. For `get_commit`, look inside `diffs`. The server paginates `compare` locally in groups of 20 files.
2. When a file has a non-null `next_diff_offset`, repeat the call with the same page settings. Set `file_path` to its `new_path` or `old_path` and copy `next_diff_offset` into `diff_offset`. Append each returned `diff` until the offset is null. Each call fetches the page again, so restart if the refs or merge request change.
3. Check `truncated` on each file and on the diff page. For `compare`, `diffs_truncated` also covers additional pages and `compare_timeout`. A truncated file with no continuation indicates GitLab omitted patch content, for example when `collapsed` or `too_large` is set.

For example, to continue a file on the first page of `gitlab_mr_changes` after receiving `next_diff_offset: 8000`, use these arguments.

```json
{"project_id":"42","mr_iid":7,"page":1,"file_path":"src/main.js","diff_offset":8000}
```

## Development

Run `npm ci` and `npm test`. The tests exercise the MCP stdio transport against a local mock GitLab server.
