# GitLab Readonly MCP

A local, **read-only** MCP server for GitLab.com and self-managed GitLab. Its 37 tools use only GET requests to the GitLab REST API v4. To protect sensitive data, the server omits CI/CD variable values from variable listings and runner registration tokens from project and group details.

## Setup

Install Node.js 20 or later. For MCP clients that use `mcpServers`, add the following JSON to your configuration. Codex uses TOML in `config.toml` with the same command, arguments and environment variables.

```json
{
  "mcpServers": {
    "gitlab_readonly_mcp": {
      "command": "npx",
      "args": ["-y", "@vme999/gitlab_readonly_mcp@latest"],
      "env": {
        "GITLAB_URL": "https://gitlab.example.com",
        "GITLAB_TOKEN": "your-read-api-token"
      }
    }
  }
}
```

Set `GITLAB_URL` to your GitLab instance and `GITLAB_TOKEN` to a personal access token with the `read_api` scope. Keep the token private and restart the server after changing the configuration.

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

Projects and groups accept IDs, namespace paths or GitLab URLs. For issues and merge requests, use the project-local number after `#` or `!`.

Repository files and job logs may still contain secrets.

## What's new in 0.3.0

- Start without credentials and get setup instructions when you run a query.
- Use a GitLab resource URL or continue passing separate IDs on supported tools.
- Get shorter responses with selected fields. Use `detail_level: "full"` where available for complete text.
- Resume large files from the exact point where the previous response ended.
- Identify configuration, permission and network failures by error code.

## Development

Run `npm ci` and `npm test`. The tests exercise the MCP stdio transport against a local mock GitLab server.
