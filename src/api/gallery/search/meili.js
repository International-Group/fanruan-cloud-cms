'use strict';
const { setTimeout: sleep } = require('node:timers/promises');
const { settings } = require('./projection');

function createClient({ host, key, index }) {
  if (!/^gallery_templates(?:_[a-z0-9]+)*$/.test(index)) throw new Error('Invalid Gallery search index');
  const endpoint = new URL(host);
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash || endpoint.pathname !== '/') throw new Error('Invalid Gallery search host');

  async function request(path, method = 'GET', body) {
    const response = await fetch(new URL(path, endpoint), {
      method,
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(4000),
    });
    const result = await response.json();
    if (!response.ok) {
      const error = new Error('Meilisearch HTTP ' + response.status);
      error.code = result.code;
      throw error;
    }
    return result;
  }

  async function wait({ taskUid }) {
    if (!Number.isSafeInteger(taskUid)) throw new Error('Meilisearch did not accept task');
    const deadline = Date.now() + 12000;
    do {
      const task = await request('/tasks/' + taskUid);
      if (task.status === 'succeeded') return;
      if (task.status === 'failed' || task.status === 'canceled') {
        throw new Error('Meilisearch task ' + task.status + ' (' + (task.error?.code || 'unknown') + ')');
      }
      await sleep(200);
    } while (Date.now() < deadline);
    throw new Error('Meilisearch task is still pending');
  }

  const path = '/indexes/' + index;
  return {
    async prepare() {
      let current;
      try {
        current = await request(path + '/settings');
      } catch (error) {
        if (error.code !== 'index_not_found') throw error;
        try {
          await wait(await request('/indexes', 'POST', { uid: index, primaryKey: 'documentId' }));
        } catch (error) {
          // An operator may provision the index while the app is starting.
          if (!error.message.includes('index_already_exists')) throw error;
        }
        current = await request(path + '/settings');
      }
      if (Object.entries(settings).some(([field, value]) => JSON.stringify(field === 'filterableAttributes' ? [...(current[field] || [])].sort() : current[field]) !==
        JSON.stringify(field === 'filterableAttributes' ? [...value].sort() : value))) {
        await wait(await request(path + '/settings', 'PATCH', settings));
      }
    },
    async fingerprints() {
      const indexed = new Map();
      for (let offset = 0; ; offset += 200) {
        const result = await request(path + '/documents?fields=documentId,fingerprint&limit=200&offset=' + offset);
        for (const row of result.results) indexed.set(row.documentId, row.fingerprint);
        if (result.results.length < 200) return indexed;
      }
    },
    async replace(documents) {
      if (documents.length) await wait(await request(path + '/documents', 'POST', documents));
    },
    async remove(ids) {
      if (ids.length) await wait(await request(path + '/documents/delete-batch', 'POST', ids));
    },
  };
}

module.exports = { createClient };
