# GitLab Readonly MCP

A local MCP server for querying GitLab through its REST API. It runs over standard input and output and exposes 37 read tools. It supports GitLab.com and self-managed GitLab instances with API v4.

## Setup

Use Node.js 20 or later and a GitLab personal access token with the `read_api` scope. The token retains its GitLab project and group permissions.

Add this entry to your Codex configuration and set `GITLAB_TOKEN` to your PAT. Keep the configuration containing your token private.

```toml
[mcp_servers.gitlab_readonly_mcp]
command = "npx"
args = ["-y", "@vme999/gitlab_readonly_mcp@0.1.1"]
startup_timeout_sec = 60

[mcp_servers.gitlab_readonly_mcp.env]
GITLAB_URL = "https://gitlab.example.com"
GITLAB_TOKEN = "your-read-api-token"
```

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

Use a project ID, a full namespace path, or a project URL from the configured GitLab instance. Issue and merge request tools take project-local IIDs, the numbers after `#` and `!`. List tools return `next_page` when another page is available. Batch file reads accept up to eight files at one ref and return errors per file.

GitLab API calls use GET. Project and group CI/CD variable tools omit variable values. File contents, diffs, and job logs are bounded. Some GitLab instances only search the default branch. Access to individual endpoints depends on GitLab version, plan, and permissions.

## Development

Run `npm install` and `npm test`. The test exercises the MCP stdio transport against a local mock GitLab server.
