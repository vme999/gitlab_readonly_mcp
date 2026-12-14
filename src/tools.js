import { z } from 'zod';
import { GitLabError } from './gitlab.js';

const text = z.string().min(1);
const opt = text.optional();
const id = z.number().int().positive();
const project = text.describe('Project ID, namespace/project path, or GitLab web URL');
const group = text.describe('Group ID, group path, or GitLab web URL');
const pages = {
  page: id.optional().describe('Follow next_page to continue'),
  per_page: z.number().int().min(1).max(100).optional(),
};
const ref = opt.describe('Branch, tag, or commit SHA. Defaults to the default branch when supported.');
const mr = { project_id: project, mr_iid: id.describe('Merge request IID shown after !') };
const previewFields = ['id', 'name', 'path_with_namespace', 'description', 'default_branch', 'web_url', 'visibility', 'last_activity_at'];
const projectFields = [
  ...previewFields, 'path', 'name_with_namespace', 'created_at', 'updated_at', 'archived', 'empty_repo',
  'http_url_to_repo', 'ssh_url_to_repo', 'readme_url', 'avatar_url', 'topics', 'star_count', 'forks_count',
  'open_issues_count', 'issues_enabled', 'merge_requests_enabled', 'jobs_enabled', 'wiki_enabled',
  'merge_method', 'only_allow_merge_if_pipeline_succeeds', 'only_allow_merge_if_all_discussions_are_resolved',
  'remove_source_branch_after_merge', 'squash_option', 'shared_runners_enabled', 'group_runners_enabled',
];
const groupPreviewFields = ['id', 'name', 'full_path', 'parent_id', 'visibility', 'web_url'];
const groupFields = [
  ...groupPreviewFields, 'path', 'full_name', 'description', 'avatar_url', 'created_at', 'archived',
  'project_creation_level', 'subgroup_creation_level', 'request_access_enabled', 'require_two_factor_authentication',
];
const mrFields = ['id', 'iid', 'title', 'state', 'author', 'assignees', 'reviewers', 'source_branch', 'target_branch', 'draft', 'labels', 'created_at', 'updated_at', 'web_url'];
const variableFields = ['key', 'variable_type', 'protected', 'masked', 'hidden', 'raw', 'environment_scope'];
const issueFields = ['id', 'iid', 'title', 'state', 'author', 'assignees', 'labels', 'created_at', 'updated_at', 'web_url'];
const fileRange = {
  file_path: text.describe('Path relative to the repository root'),
  start_line: id.optional().describe('First line, inclusive, one-based'),
  end_line: id.optional().describe('Last line, inclusive, one-based'),
};
const diffOptions = {
  file_path: opt.describe('Read one diff on this page by new_path or old_path'),
  diff_offset: z.number().int().nonnegative().optional().describe(
    'Resume at next_diff_offset with the same file_path and pagination settings'),
};

function pick(value, fields) {
  return Object.fromEntries(fields.filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]]));
}

function segment(value) {
  if (value === '.' || value === '..') throw new GitLabError('Invalid path segment.');
  return encodeURIComponent(value);
}

function clip(value, cap) {
  return { text: value.slice(0, cap), truncated: value.length > cap };
}

function ok(value) {
  return { content: [{ type: 'text', text: JSON.stringify(value) }] };
}

function err(error) {
  const message = error instanceof GitLabError ? error.message : 'Could not process the GitLab response.';
  return { ...ok({ error: message, status: error.status }), isError: true };
}

export function registerTools(server, client) {
  const p = value => '/projects/' + client.encodeId(value);
  const g = value => '/groups/' + client.encodeId(value, 'group');
  const m = (project_id, mr_iid) => p(project_id) + '/merge_requests/' + mr_iid;
  const pipeline = (project_id, pipeline_id) => p(project_id) + '/pipelines/' + pipeline_id;

  function tool(name, description, inputSchema, run) {
    server.registerTool('gitlab_' + name, {
      description, inputSchema,
      annotations: { readOnlyHint: true, idempotentHint: true, destructiveHint: false, openWorldHint: true },
    }, async args => {
      try {
        return ok(await run(args));
      } catch (error) {
        return err(error);
      }
    });
  }

  async function list(path, params, fields) {
    const result = await client.list(path, params);
    return fields ? { ...result, items: result.items.map(item => pick(item, fields)) } : result;
  }

  function projectList(name, description, route, schema = {}, fields) {
    tool(name, description, { project_id: project, ...schema, ...pages },
      ({ project_id, ...params }) => list(p(project_id) + route, params, fields));
  }

  function mrList(name, description, route) {
    tool(name, description, { ...mr, ...pages },
      ({ project_id, mr_iid, ...params }) => list(m(project_id, mr_iid) + route, params));
  }

  async function readFileAt(project_id, resolvedRef, file, limit) {
    const { file_path, start_line, end_line } = file;
    if (start_line && end_line && start_line > end_line) {
      throw new GitLabError('start_line must be less than or equal to end_line.');
    }
    const data = await client.one(p(project_id) + '/repository/files/' + segment(file_path), { ref: resolvedRef });
    let decoded;
    try {
      decoded = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(data.content, 'base64'));
    } catch {
      throw new GitLabError('The file is not UTF-8 text.');
    }
    if (decoded.includes('\0')) throw new GitLabError('The file appears to be binary.');
    const lines = decoded.length ? decoded.split(/\r\n|\n|\r/) : [];
    if (lines.at(-1) === '' && /[\r\n]$/.test(decoded)) lines.pop();
    const selected = start_line || end_line ? lines.slice((start_line ?? 1) - 1, end_line).join('\n') : decoded;
    const result = clip(selected, limit);
    return {
      file_path, ref: resolvedRef, size: data.size, last_commit_id: data.last_commit_id,
      total_lines: lines.length, start_line, end_line, truncated: result.truncated, content: result.text,
    };
  }

  async function resolveRef(project_id, value) {
    if (value) return value;
    const detail = await client.one(p(project_id));
    if (!detail.default_branch) throw new GitLabError('The project has no default branch. Specify a ref.');
    return detail.default_branch;
  }

  tool('list_projects', 'Find projects by name or path. Defaults to projects where the caller is a member.', {
    search: opt, membership: z.boolean().optional(), archived: z.boolean().optional(),
    group_id: group.optional(), ...pages,
  }, ({ group_id, membership, search, ...params }) => {
    const route = group_id ? g(group_id) + '/projects' : '/projects';
    return list(route, {
      ...params, search, membership: group_id ? undefined : (membership ?? true),
      include_subgroups: group_id ? true : undefined,
      search_namespaces: search?.includes('/') && !group_id ? true : undefined,
      simple: true,
    }, previewFields);
  });

  tool('get_project', 'Read project metadata, selected settings and default branch.', { project_id: project },
    async ({ project_id }) => {
      const project = await client.one(p(project_id));
      const detail = pick(project, projectFields);
      if (project.namespace) detail.namespace = pick(project.namespace, [...groupPreviewFields, 'path', 'kind']);
      return detail;
    });

  tool('get_users', 'Find GitLab users by exact username.', { usernames: z.array(text).min(1).max(8) },
    async ({ usernames }) => ({
      items: await Promise.all([...new Set(usernames)].map(async username => {
        const list = await client.one('/users', { username, per_page: 5 });
        const match = list.find(user => user.username.toLowerCase() === username.toLowerCase());
        return match ? pick(match, ['id', 'username', 'name', 'state', 'web_url']) : { username, found: false };
      })),
    }));

  tool('list_groups', 'List groups visible to the caller.', { search: opt, ...pages },
    params => list('/groups', params, groupPreviewFields));
  tool('get_group', 'Read group metadata and selected settings. Use gitlab_list_projects for projects.', { group_id: group },
    async ({ group_id }) => pick(await client.one(g(group_id), { with_projects: false }), groupFields));

  projectList('list_tree', 'List files and directories at a ref.', '/repository/tree', {
    path: opt, ref, recursive: z.boolean().optional(),
  });
  tool('get_file', 'Read a UTF-8 file, optionally limited to a range of lines.', {
    project_id: project, ref, ...fileRange,
  }, async ({ project_id, ref, ...file }) => readFileAt(project_id, await resolveRef(project_id, ref), file, 24_000));

  tool('get_files', 'Read up to eight UTF-8 files at one ref, with optional per-file line ranges.', {
    project_id: project, ref, files: z.array(z.object(fileRange)).min(1).max(8),
  }, async ({ project_id, ref, files }) => {
    const resolved = await resolveRef(project_id, ref);
    const cap = Math.min(24_000, Math.floor(48_000 / files.length));
    return {
      ref: resolved,
      items: await Promise.all(files.map(async file => {
        try {
          return await readFileAt(project_id, resolved, file, cap);
        } catch (error) {
          const message = error instanceof GitLabError ? error.message : 'Could not read this file.';
          return { file_path: file.file_path, error: message, status: error.status };
        }
      })),
    };
  });

  tool('search_code', 'Search code in a project. GitLab may limit results to the default branch.', {
    project_id: project, search: text, ref, ...pages,
  }, async ({ project_id, search, ref, ...params }) => {
    const result = await list(p(project_id) + '/search', { ...params, scope: 'blobs', search, ref });
    return {
      ...result, requested_ref: ref ?? null,
      items: result.items.map(item => {
        const snippet = clip(item.data || '', 1500);
        return { path: item.path ?? item.filename, ref: item.ref, startline: item.startline,
          data: snippet.text, truncated: snippet.truncated };
      }),
    };
  });

  projectList('list_branches', 'List repository branches.', '/repository/branches', { search: opt });
  projectList('list_commits', 'List commits, optionally scoped to a ref, path, and time range.', '/repository/commits', {
    ref_name: ref, path: opt, since: opt, until: opt, author: opt,
  });
  tool('get_commit', 'Read a commit. Set include_diff to true for file diffs and continuation.', {
    project_id: project, sha: text, include_diff: z.boolean().optional(), ...pages, ...diffOptions,
  }, async ({ project_id, sha, include_diff, file_path, diff_offset, ...params }) => {
    if (!include_diff && (file_path || diff_offset !== undefined)) {
      throw new GitLabError('Set include_diff to true to read a file diff.');
    }
    const path = p(project_id) + '/repository/commits/' + segment(sha);
    const commit = await client.one(path);
    if (!include_diff) return commit;
    return { commit, diffs: trimDiffs(await list(path + '/diff', params), file_path, diff_offset) };
  });

  tool('compare', 'Compare two refs. Follow next_page for more files and next_diff_offset for more patch text.', {
    project_id: project, from: text, to: text, straight: z.boolean().optional(),
    page: pages.page.describe('Page of 20 file diffs, starting at 1'), ...diffOptions,
  }, async ({ project_id, page = 1, file_path, diff_offset, ...params }) => {
    const result = await client.one(p(project_id) + '/repository/compare', params);
    const diffs = Array.isArray(result.diffs) ? result.diffs : [];
    const commits = Array.isArray(result.commits) ? result.commits : [];
    const start = (page - 1) * 20;
    const next = start + 20 < diffs.length ? page + 1 : null;
    const preview = trimDiffs({ items: diffs.slice(start, start + 20) }, file_path, diff_offset);
    return { ...result, commits: commits.slice(0, 50), commits_truncated: commits.length > 50,
      diffs: preview.items, has_more: next !== null, next_page: next,
      diffs_truncated: preview.truncated || next !== null || result.compare_timeout === true || !Array.isArray(result.diffs) };
  });

  tool('get_blame', 'Read git blame for a file, optionally limited to a range of lines.', {
    project_id: project, ref, ...fileRange,
  }, async ({ project_id, file_path, ref, start_line, end_line }) => {
    if (start_line && end_line && start_line > end_line) throw new GitLabError('Invalid line range.');
    const resolved = await resolveRef(project_id, ref);
    const data = await client.one(p(project_id) + '/repository/files/' + segment(file_path) + '/blame', {
      ref: resolved, 'range[start]': start_line, 'range[end]': end_line,
    });
    let budget = 24_000;
    const items = [];
    for (const block of data) {
      if (budget === 0 || items.length === 200) break;
      const seen = clip(block.lines.join('\n'), budget);
      budget -= seen.text.length;
      items.push({ commit: pick(block.commit, ['id', 'short_id', 'title', 'author_name', 'authored_date']),
        content: seen.text, truncated: seen.truncated });
    }
    return { ref: resolved, items, truncated: items.length < data.length || items.some(item => item.truncated) };
  });

  projectList('list_mrs', 'List project merge requests with state, author, branch, and update filters.', '/merge_requests', {
    state: z.enum(['opened', 'closed', 'merged', 'locked', 'all']).optional(),
    scope: z.enum(['created_by_me', 'assigned_to_me', 'all']).optional(),
    search: opt, author_username: opt, assignee_username: opt, labels: opt,
    source_branch: opt, target_branch: opt, updated_after: opt,
  }, mrFields);
  tool('get_mr', 'Read merge request details.', mr, ({ project_id, mr_iid }) => client.one(m(project_id, mr_iid)));
  tool('mr_changes', 'Read a page of merge request file diffs.', { ...mr, ...pages, ...diffOptions },
    async ({ project_id, mr_iid, file_path, diff_offset, ...params }) =>
      trimDiffs(await list(m(project_id, mr_iid) + '/diffs', params), file_path, diff_offset));
  mrList('list_mr_commits', 'List commits included in a merge request.', '/commits');
  mrList('list_mr_discussions', 'List discussions on a merge request.', '/discussions');
  mrList('list_mr_notes', 'List notes on a merge request.', '/notes');
  mrList('list_draft_notes', 'List the caller’s draft notes on a merge request.', '/draft_notes');
  mrList('list_mr_pipelines', 'List pipelines associated with a merge request.', '/pipelines');
  tool('get_mr_approvals', 'Read the approval state of a merge request.', mr,
    ({ project_id, mr_iid }) => client.one(m(project_id, mr_iid) + '/approvals'));
  mrList('list_mr_approval_rules', 'List approval rules attached to a merge request.', '/approval_rules');
  tool('get_project_approvals', 'Read project-level approval configuration.', { project_id: project },
    ({ project_id }) => client.one(p(project_id) + '/approvals'));
  projectList('list_project_approval_rules', 'List project-level approval rules.', '/approval_rules');

  projectList('list_issues', 'List issues filtered by state, labels, text, or assignee.', '/issues', {
    state: z.enum(['opened', 'closed', 'all']).optional(), labels: opt, search: opt, assignee_username: opt,
  }, issueFields);
  tool('get_issue', 'Read an issue by the IID shown after #.', { project_id: project, issue_iid: id },
    ({ project_id, issue_iid }) => client.one(p(project_id) + '/issues/' + issue_iid));

  projectList('list_pipelines', 'List project pipelines.', '/pipelines', { ref, status: opt, source: opt });
  tool('get_pipeline', 'Read pipeline details and optionally one page of jobs.', {
    project_id: project, pipeline_id: id, include_jobs: z.boolean().optional(), ...pages,
  }, async ({ project_id, pipeline_id, include_jobs, ...params }) => {
    const path = pipeline(project_id, pipeline_id);
    const detail = await client.one(path);
    return include_jobs ? { pipeline: detail, jobs: await list(path + '/jobs', params) } : detail;
  });
  tool('get_job_log', 'Read a bounded tail of the job log.', {
    project_id: project, job_id: id, tail_lines: z.number().int().min(1).max(2000).optional(),
  }, async ({ project_id, job_id, tail_lines = 200 }) => {
    const { data } = await client.get(p(project_id) + '/jobs/' + job_id + '/trace', {}, { raw: true });
    const lines = data.split(/\r?\n/);
    if (lines.at(-1) === '') lines.pop();
    const excerpt = lines.slice(-tail_lines).join('\n');
    return { log: excerpt.slice(-24_000), total_lines: lines.length,
      truncated: lines.length > tail_lines || excerpt.length > 24_000 };
  });
  projectList('list_variables', 'List project CI/CD variable metadata. Values are omitted.', '/variables', {}, variableFields);
  tool('list_group_variables', 'List group CI/CD variable metadata. Values are omitted.', {
    group_id: group, ...pages,
  }, ({ group_id, ...params }) => list(g(group_id) + '/variables', params, variableFields));

  projectList('list_tags', 'List repository tags.', '/repository/tags', { search: opt });
  tool('get_tag', 'Read a tag by name.', { project_id: project, tag_name: text },
    ({ project_id, tag_name }) => client.one(p(project_id) + '/repository/tags/' + segment(tag_name)));
  projectList('list_releases', 'List project releases.', '/releases');
  tool('get_release', 'Read a release by tag name.', { project_id: project, tag_name: text },
    ({ project_id, tag_name }) => client.one(p(project_id) + '/releases/' + segment(tag_name)));
}

function diffLimit(items) {
  // Reserve space for every file and redistribute unused space from short patches.
  let budget = 48_000;
  const sizes = items.map(item => item.diff?.length ?? 0).sort((a, b) => a - b);
  for (const [index, size] of sizes.entries()) {
    const share = Math.min(12_000, Math.floor(budget / (sizes.length - index)));
    if (size >= share) return share;
    budget -= size;
  }
  return 12_000;
}

function trimDiffs(result, filePath, offset = 0) {
  let files = result.items;
  if (filePath) {
    const file = files.find(item => item.new_path === filePath) ?? files.find(item => item.old_path === filePath);
    if (!file) throw new GitLabError('File not found on this diff page. Check file_path and page settings.');
    files = [file];
  } else if (offset) {
    throw new GitLabError('Specify file_path when using diff_offset.');
  }
  const limit = diffLimit(files);
  const items = files.map(item => {
    const patch = item.diff ?? '';
    if (offset && (offset >= patch.length || /[\uDC00-\uDFFF]/.test(patch[offset]))) {
      throw new GitLabError('Invalid diff_offset. Use next_diff_offset from the previous result.');
    }
    let end = Math.min(offset + limit, patch.length);
    // Keep both halves of a UTF-16 surrogate pair in the same chunk.
    if (end < patch.length && /[\uDC00-\uDFFF]/.test(patch[end])) end--;
    const more = end < patch.length;
    return {
      ...pick(item, ['old_path', 'new_path', 'new_file', 'renamed_file', 'deleted_file', 'collapsed', 'too_large']),
      diff: patch.slice(offset, end), next_diff_offset: more ? end : null,
      truncated: more || item.collapsed === true || item.too_large === true || item.diff == null,
    };
  });
  return { ...result, items, count: items.length, truncated: items.some(item => item.truncated) };
}
