import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { GitLabClient, readConfig } from '../src/gitlab.js';

test('configuration requires a valid GITLAB_TOKEN value', () => {
  const instance = 'https://gitlab.example.com';
  const env = { GITLAB_URL: instance };
  for (const token of [undefined, ' ', 'invalid token']) {
    assert.throws(() => readConfig({ ...env, GITLAB_TOKEN: token }), /Set GITLAB_TOKEN/);
  }
  assert.deepEqual(readConfig({ ...env, GITLAB_TOKEN: ' mock-token\n' }), {
    instance, token: 'mock-token',
  });
});

test('group web URLs keep the configured root and normalize only the group route', () => {
  const root = 'https://gitlab.example.com/gitlab';
  const client = new GitLabClient({ instance: root + '/api/v4', token: 'mock-token' });
  for (const input of ['team/sub', 'team%2Fsub', root + '/groups/team/sub/', root + '/team/sub',
    root + '/groups/team/sub/-/settings/general?tab=foo#test']) {
    assert.equal(client.encodeId(input, 'group'), 'team%2Fsub');
  }
  assert.equal(client.encodeId('9', 'group'), '9');
  assert.equal(client.encodeId('groups/demo', 'group'), 'groups%2Fdemo');
  assert.equal(client.encodeId(root + '/groups/demo.git/'), 'groups%2Fdemo');
  assert.throws(() => client.encodeId(root + '/groups/', 'group'), /Provide a project or group/);
  assert.throws(() => client.encodeId('https://gitlab.example.com/groups/team', 'group'), /configured GitLab/);
  assert.throws(() => client.encodeId('https://other.invalid/gitlab/groups/team', 'group'), /configured GitLab/);
});

async function startServer(t, handleRequest) {
  const requests = [];
  const mock = createServer((req, res) => {
    const url = new URL(req.url, 'http://' + req.headers.host);
    requests.push({ method: req.method, token: req.headers['private-token'], url });
    const reply = (data, status = 200, headers = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(data));
    };
    handleRequest(url, reply);
  });
  mock.listen(0, '127.0.0.1');
  await once(mock, 'listening');
  const instance = 'http://127.0.0.1:' + mock.address().port;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../src/cli.js', import.meta.url))],
    env: { GITLAB_URL: instance, GITLAB_TOKEN: 'mock-token' },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'mock-gitlab-test', version: '1' });
  t.after(async () => {
    await client.close();
    await new Promise(resolve => mock.close(resolve));
    assert.ok(requests.every(req => req.method === 'GET' && req.token === 'mock-token'));
  });
  await client.connect(transport);

  async function call(name, args) {
    const result = await client.callTool({ name: 'gitlab_' + name, arguments: args });
    return { error: result.isError ?? false, data: JSON.parse(result.content[0].text) };
  }
  return { instance, client, call, requests };
}

test('stdio tools read GitLab, paginate, and omit variable values', async t => {
  const { instance, client, call, requests } = await startServer(t, (url, reply) => {
    const path = url.pathname;
    if (path === '/api/v4/projects') {
      if (url.searchParams.get('page') === '2') return reply([]);
      return reply([{ id: 42, path_with_namespace: 'team/demo', default_branch: 'main', unused: true }],
        200, { link: '</api/v4/projects?page=2>; rel="next"' });
    }
    if (path === '/api/v4/projects/team%2Fdemo') return reply({ id: 42, default_branch: 'main' });
    if (path === '/api/v4/projects/team%2Fdemo/repository/files/docs%2Fsample.md') {
      return reply({ size: 14, content: Buffer.from('one\ntwo\nthree\n').toString('base64') });
    }
    if (path === '/api/v4/projects/42/merge_requests/7/diffs') {
      return reply([{ old_path: 'a.txt', new_path: 'a.txt', diff: 'x'.repeat(13000) }], 200,
        { 'x-next-page': '2' });
    }
    if (path === '/api/v4/projects/42/variables' || path === '/api/v4/groups/9/variables') {
      return reply([{ key: 'TEST', value: 'mock-sensitive-value', masked: false, protected: true }]);
    }
    if (path === '/api/v4/users') return reply([{ id: 7, username: 'example', name: 'Example' }]);
    if (path === '/api/v4/projects/302') return reply({}, 302, { location: 'https://example.invalid' });
    return reply({ message: 'mock server body must not be exposed' }, 404);
  });
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(client.getServerVersion().version, pkg.version);
  const tools = (await client.listTools()).tools;
  assert.equal(tools.length, 37);
  assert.equal(new Set(tools.map(tool => tool.name)).size, 37);
  assert.ok(tools.every(tool => tool.annotations.readOnlyHint && !tool.annotations.destructiveHint));

  const projects = await call('list_projects', { search: 'team/demo' });
  assert.equal(projects.error, false);
  assert.equal(projects.data.next_page, 2);
  assert.equal(projects.data.items[0].path_with_namespace, 'team/demo');
  assert.equal(projects.data.items[0].unused, undefined);
  assert.equal((await call('list_projects', { page: 2 })).data.has_more, false);
  assert.equal(requests[0].url.searchParams.get('search_namespaces'), 'true');
  assert.equal(requests[0].url.searchParams.get('membership'), 'true');

  const beforeBatch = requests.length;
  const batch = await call('get_files', {
    project_id: instance + '/team/demo/-/blob/main/docs/sample.md',
    files: [{ file_path: 'docs/sample.md', start_line: 2, end_line: 2 }, { file_path: 'missing' }],
  });
  assert.equal(batch.error, false);
  assert.equal(batch.data.ref, 'main');
  assert.equal(batch.data.items[0].content, 'two');
  assert.equal(batch.data.items[0].total_lines, 3);
  assert.equal(batch.data.items[1].status, 404);
  assert.equal(requests.slice(beforeBatch).filter(req => req.url.pathname === '/api/v4/projects/team%2Fdemo').length, 1);

  const diff = await call('mr_changes', { project_id: '42', mr_iid: 7 });
  assert.equal(diff.data.next_page, 2);
  assert.equal(diff.data.items[0].truncated, true);
  assert.equal(diff.data.items[0].diff.length, 12000);
  for (const [name, args] of [['list_variables', { project_id: '42' }], ['list_group_variables', { group_id: '9' }]]) {
    const variables = await call(name, args);
    assert.deepEqual(variables.data.items, [{ key: 'TEST', masked: false, protected: true }]);
  }

  const users = await call('get_users', { usernames: ['Example'] });
  assert.equal(users.data.items[0].username, 'example');
  const wrongHost = await call('get_project', { project_id: 'https://example.invalid/team/demo' });
  assert.equal(wrongHost.error, true);
  assert.match(wrongHost.data.error, /configured GitLab instance/);
  const redirect = await call('get_project', { project_id: '302' });
  assert.equal(redirect.data.status, 302);
  const missing = await call('get_project', { project_id: '99' });
  assert.equal(missing.data.status, 404);
  assert.doesNotMatch(missing.data.error, /mock server body/);
});

test('project and group details return only allowed metadata, including nested fields', async t => {
  const secrets = { runners_token: 'mock-runner-secret', import_url: 'mock-private-url', future_field: 'private' };
  const { instance, call, requests } = await startServer(t, (url, reply) => {
    if (url.pathname === '/api/v4/projects/42') {
      return reply({ id: 42, default_branch: 'main', namespace: { full_path: 'team/sub', ...secrets }, ...secrets });
    }
    if (url.pathname === '/api/v4/groups/team%2Fsub') {
      return reply({ id: 9, full_path: 'team/sub', parent_id: 2, ...secrets, projects: [secrets], shared_projects: [secrets] });
    }
    if (url.pathname === '/api/v4/groups/team%2Fsub/projects') return reply([{ id: 42, ...secrets }]);
    if (url.pathname === '/api/v4/groups/team%2Fsub/variables') return reply([{ key: 'ENV', value: 'private' }]);
    return reply({}, 404);
  });
  const group_id = instance + '/groups/team/sub/-/settings/ci_cd';
  assert.deepEqual((await call('get_project', { project_id: '42' })).data,
    { id: 42, default_branch: 'main', namespace: { full_path: 'team/sub' } });
  assert.deepEqual((await call('get_group', { group_id })).data, { id: 9, full_path: 'team/sub', parent_id: 2 });
  assert.equal(requests.at(-1).url.searchParams.get('with_projects'), 'false');
  assert.deepEqual((await call('list_projects', { group_id })).data.items, [{ id: 42 }]);
  assert.deepEqual((await call('list_group_variables', { group_id })).data.items, [{ key: 'ENV' }]);
});

test('MR diffs share the page budget and resume each file without gaps', async t => {
  const files = Array.from({ length: 6 }, (_, i) => ({
    new_path: i + '.js', diff: String(i).repeat(12_000),
  }));
  const { call, requests } = await startServer(t, (url, reply) => reply(files, 200, { 'x-next-page': '3' }));
  const args = { project_id: '42', mr_iid: 7, page: 2, per_page: 6 };
  const { data } = await call('mr_changes', args);
  assert.equal(data.count, 6);
  assert.equal(data.next_page, 3);
  assert.equal(data.truncated, true);
  for (const [i, item] of data.items.entries()) {
    assert.equal(item.diff.length, 8_000);
    assert.equal(item.next_diff_offset, 8_000);
    const tail = await call('mr_changes', { ...args, file_path: item.new_path, diff_offset: item.next_diff_offset });
    assert.equal(tail.data.count, 1);
    assert.equal(tail.data.truncated, false);
    assert.equal(tail.data.items[0].next_diff_offset, null);
    assert.equal(item.diff + tail.data.items[0].diff, files[i].diff);
  }
  for (const { url } of requests) {
    assert.equal(url.pathname, '/api/v4/projects/42/merge_requests/7/diffs');
    assert.deepEqual(Object.fromEntries(url.searchParams), { per_page: '6', page: '2' });
  }
  const missing = await call('mr_changes', { ...args, file_path: 'missing' });
  assert.equal(missing.error, true);
  assert.match(missing.data.error, /diff page/);
  const noFile = await call('mr_changes', { ...args, diff_offset: 1 });
  assert.equal(noFile.error, true);
  assert.match(noFile.data.error, /file_path/);
});

test('commit diff chunks preserve Unicode, handle renames and report GitLab omissions', async t => {
  const patch = 'a'.repeat(11_999) + '🌍' + 'b'.repeat(12_000);
  const { call, requests } = await startServer(t, (url, reply) => {
    if (url.pathname === '/api/v4/projects/42/repository/commits/abc') return reply({ id: 'abc' });
    if (url.pathname.endsWith('/commits/abc/diff')) return reply([
      { old_path: 'old', new_path: 'new', renamed_file: true, diff: patch },
      { new_path: 'large', too_large: true, diff: '' },
      { new_path: 'collapsed', collapsed: true },
      { new_path: 'empty', diff: '' },
      { new_path: 'small', diff: 'short' },
    ]);
    return reply({}, 404);
  });
  const args = { project_id: '42', sha: 'abc' };
  assert.deepEqual((await call('get_commit', args)).data, { id: 'abc' });
  assert.match((await call('get_commit', { ...args, file_path: 'old' })).data.error, /include_diff/);
  const options = { ...args, include_diff: true };
  const { diffs } = (await call('get_commit', options)).data;
  assert.equal(diffs.truncated, true);
  const [first, large, collapsed, empty, small] = diffs.items;
  assert.equal(first.next_diff_offset, 11_999);
  assert.equal(first.diff, 'a'.repeat(11_999));
  for (const item of [large, collapsed]) {
    assert.equal(item.truncated, true);
    assert.equal(item.next_diff_offset, null);
  }
  assert.equal(empty.truncated, false);
  assert.equal(small.diff, 'short');
  const resume = offset => call('get_commit', { ...options, file_path: 'old', diff_offset: offset });
  const second = (await resume(first.next_diff_offset)).data.diffs.items[0];
  assert.equal(second.new_path, 'new');
  assert.equal(second.next_diff_offset, 23_999);
  const last = (await resume(second.next_diff_offset)).data.diffs;
  assert.equal(last.truncated, false);
  assert.equal(first.diff + second.diff + last.items[0].diff, patch);
  assert.equal((await resume(12_000)).error, true);
  assert.equal((await resume(patch.length + 1)).error, true);
  assert.ok(requests.every(({ url }) => !url.searchParams.has('file_path') && !url.searchParams.has('diff_offset')));
});

test('compare reports file clipping, further diff pages and upstream timeouts separately', async t => {
  const { call, requests } = await startServer(t, (url, reply) => {
    const to = url.searchParams.get('to');
    if (to === 'omitted') return reply({ commits: [] });
    if (to === 'timeout') return reply({ compare_timeout: true, diffs: [] });
    if (to === 'many') return reply({ diffs: Array.from({ length: 21 }, (_, i) => ({ new_path: String(i), diff: '+' })) });
    return reply({ diffs: [{ new_path: 'file', diff: 'x'.repeat(12_000) + 'rest' }] });
  });
  const args = { project_id: '42', from: 'main', to: 'branch' };
  const first = (await call('compare', args)).data;
  assert.equal(first.diffs_truncated, true);
  assert.equal(first.next_page, null);
  const tail = (await call('compare', { ...args, file_path: 'file', diff_offset: first.diffs[0].next_diff_offset })).data;
  assert.equal(tail.diffs[0].diff, 'rest');
  assert.equal(tail.diffs_truncated, false);
  const many = (await call('compare', { ...args, to: 'many' })).data;
  assert.equal(many.diffs.length, 20);
  assert.equal(many.diffs_truncated, true);
  assert.equal(many.next_page, 2);
  const last = (await call('compare', { ...args, to: 'many', page: many.next_page })).data;
  assert.equal(last.diffs.length, 1);
  assert.equal(last.diffs[0].new_path, '20');
  assert.equal(last.next_page, null);
  assert.equal(last.diffs_truncated, false);
  assert.equal((await call('compare', { ...args, to: 'timeout' })).data.diffs_truncated, true);
  assert.equal((await call('compare', { ...args, to: 'omitted' })).data.diffs_truncated, true);
  assert.ok(requests.every(({ url }) => url.pathname === '/api/v4/projects/42/repository/compare' &&
    [...url.searchParams.keys()].every(key => ['from', 'to'].includes(key))));
});
