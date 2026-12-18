const MAX_RESPONSE_BYTES = 24 * 1024 * 1024;

export class GitLabError extends Error {
  constructor(message, code = 'INVALID_INPUT', status) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function readConfig(env = process.env) {
  if (!env.GITLAB_URL?.trim()) throw new GitLabError('Set GITLAB_URL to the GitLab instance URL.');
  const token = env.GITLAB_TOKEN?.trim();
  if (!token || /[\x00-\x20\x7f]/.test(token)) {
    throw new GitLabError('Set GITLAB_TOKEN to a valid read_api PAT.');
  }
  return { instance: env.GITLAB_URL, token };
}

function nextPage(headers, url, currentPage) {
  const number = headers.get('x-next-page');
  if (number !== null) return Number(number) > currentPage ? Number(number) : null;
  for (const part of (headers.get('link') || '').split(/,\s*(?=<)/)) {
    const match = part.match(/^\s*<([^>]+)>.*;\s*rel\s*=\s*"?next"?(?:\s*;|\s*$)/i);
    if (!match) continue;
    try {
      const target = new URL(match[1], url);
      const page = Number(target.searchParams.get('page'));
      if (target.origin === url.origin && target.pathname === url.pathname &&
          Number.isSafeInteger(page) && page > currentPage) return page;
    } catch {
      continue;
    }
  }
  return null;
}

async function boundedText(response) {
  if (!response.body) return '';
  if (Number(response.headers.get('content-length')) > MAX_RESPONSE_BYTES) {
    await response.body.cancel();
    throw new GitLabError('The GitLab response exceeds the 24 MiB download limit.', 'RESPONSE_TOO_LARGE');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const pieces = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new GitLabError('The GitLab response exceeds the 24 MiB download limit.', 'RESPONSE_TOO_LARGE');
      }
      pieces.push(decoder.decode(value, { stream: true }));
    }
    pieces.push(decoder.decode());
    return pieces.join('');
  } finally {
    reader.releaseLock();
  }
}

export const resourceKeys = {
  merge_requests: 'mr_iid', issues: 'issue_iid', pipelines: 'pipeline_id',
  jobs: 'job_id', commit: 'sha', blob: 'file_path',
};

export class GitLabClient {
  constructor({ instance, token, fetchImpl = fetch }) {
    let site;
    try {
      site = new URL(instance);
    } catch {
      throw new GitLabError('GITLAB_URL must be a valid HTTPS instance URL.');
    }
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(site.hostname);
    if ((site.protocol !== 'https:' && !(site.protocol === 'http:' && loopback)) ||
        site.username || site.password || site.search || site.hash) {
      throw new GitLabError('Use an HTTPS GitLab URL without credentials, query, or fragment.');
    }
    this.root = site.pathname.replace(/\/+$/, '').replace(/\/api\/v4$/, '');
    this.origin = site.origin;
    this.apiRoot = this.root + '/api/v4';
    this.token = token;
    this.fetch = fetchImpl;
  }

  webUrl(input) {
    let url;
    try {
      url = new URL(input);
    } catch {
      throw new GitLabError('The GitLab URL is invalid.');
    }
    if (url.origin !== this.origin || url.username || url.password || !url.pathname.startsWith(this.root + '/')) {
      throw new GitLabError('Use a URL on the configured GitLab instance without credentials.');
    }
    return url;
  }

  resource(input, route, ref) {
    const url = this.webUrl(input);
    const path = url.pathname.slice(this.root.length + 1);
    const match = path.match(/^(.+?)\/-\/([^/]+)\/(.+?)\/?$/);
    if (!match || match[2] !== route || match[1].includes('/-/')) {
      throw new GitLabError('Expected a GitLab /-/' + route + '/ URL.');
    }
    const project_id = match[1];
    const [first, suffix] = match[3].split('/', 2);
    if (route === 'blob') {
      let decoded, branch;
      try {
        decoded = decodeURIComponent(match[3]);
        branch = ref ?? decodeURIComponent(first);
      } catch {
        throw new GitLabError('Invalid file URL encoding.');
      }
      if (!branch || !decoded.startsWith(branch + '/') || decoded.length <= branch.length + 1) {
        throw new GitLabError('Check the blob URL and ref. Specify ref for branches containing slashes.');
      }
      return { project_id, ref: branch, file_path: decoded.slice(branch.length + 1) };
    }
    if (route === 'commit') {
      if (!/^[a-f0-9]{1,64}$/i.test(first) || suffix !== undefined) throw new GitLabError('Expected a commit SHA in the URL.');
      return { project_id, sha: first };
    }
    if (!/^[1-9]\d*$/.test(first) || !Number.isSafeInteger(Number(first))) {
      throw new GitLabError('Expected a positive numeric resource ID in the URL.');
    }
    return { project_id, [resourceKeys[route]]: Number(first) };
  }

  encodeId(input, kind = 'project') {
    let value = input;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
      const url = this.webUrl(value);
      value = url.pathname.slice(this.root.length + 1).replace(/\/-\/.*$/, '').replace(/\/+$/, '');
      value = kind === 'group' ? value.replace(/^groups(?:\/|$)/, '') : value.replace(/\.git$/, '');
    }
    try {
      value = decodeURIComponent(value).replace(/^\/+|\/+$/g, '');
    } catch {
      throw new GitLabError('The GitLab path contains invalid percent encoding.');
    }
    if (!value || value.split('/').some(part => !part || part === '.' || part === '..')) {
      throw new GitLabError('Provide a project or group ID, path, or GitLab URL.');
    }
    return encodeURIComponent(value);
  }

  async get(path, params = {}, { raw = false } = {}) {
    const url = new URL(this.apiRoot + path, this.origin);
    if (url.origin !== this.origin || !url.pathname.startsWith(this.apiRoot + '/')) {
      throw new GitLabError('Invalid GitLab API path.');
    }
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }
    let response;
    try {
      response = await this.fetch(url, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'PRIVATE-TOKEN': this.token, Accept: raw ? 'text/plain' : 'application/json' },
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      if (error.name === 'TimeoutError') throw new GitLabError('GitLab request timed out.', 'TIMEOUT');
      throw new GitLabError('The GitLab request failed. Check network and instance URL.', 'NETWORK_ERROR');
    }
    if (!response.ok) {
      await response.body?.cancel();
      const hints = {
        401: ['UNAUTHORIZED', 'Check whether the PAT is valid and unexpired.'],
        403: ['FORBIDDEN', 'Check the token scopes and project or group permissions.'],
        404: ['NOT_FOUND', 'Check the resource ID, permissions, and the GitLab version.'],
        429: ['RATE_LIMITED', 'GitLab rate-limited the query. Retry later.'],
      };
      const [code, hint] = hints[response.status] ?? ['HTTP_ERROR', 'Check GitLab availability and the configured URL.'];
      throw new GitLabError('GitLab returned HTTP ' + response.status + '. ' + hint, code, response.status);
    }
    try {
      const content = await boundedText(response);
      return { data: raw ? content : JSON.parse(content), headers: response.headers, url };
    } catch (error) {
      if (error instanceof GitLabError) throw error;
      if (error.name === 'TimeoutError') throw new GitLabError('GitLab request timed out.', 'TIMEOUT');
      throw new GitLabError('GitLab returned an incomplete or invalid response.', 'INVALID_RESPONSE');
    }
  }

  async one(path, params) {
    return (await this.get(path, params)).data;
  }

  async list(path, params = {}) {
    const page = params.page ?? 1;
    const result = await this.get(path, { per_page: 20, ...params, page });
    if (!Array.isArray(result.data)) throw new GitLabError('Expected a GitLab list response.', 'INVALID_RESPONSE');
    const next = nextPage(result.headers, result.url, page);
    return { items: result.data, count: result.data.length, has_more: next !== null, next_page: next };
  }
}
