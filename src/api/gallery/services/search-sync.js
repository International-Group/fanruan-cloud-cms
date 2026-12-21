'use strict';
const { createClient } = require('../search/meili');
const { TEMPLATE, relationByUid, populate, project } = require('../search/projection');

const JOB = 'api::gallery-search-job.gallery-search-job';
const WRITE_ACTIONS = new Set(['create', 'update', 'publish', 'unpublish', 'delete', 'clone']);
const PUBLIC = { template_status: 'public' };
const PAGE_SIZE = 100;
const TICK_MS = 3000;
const RECONCILE_MS = 30 * 60 * 1000;

module.exports = ({ strapi }) => {
  const templates = () => strapi.documents(TEMPLATE);
  const jobs = () => strapi.db.query(JOB);
  const config = () => strapi.config.get('gallery.search') || {};
  const enabled = () => Boolean(config().host && config().key);
  let client, timer, running, nextReconcile = 0;
  let prepared = false;

  async function enqueue(ids) {
    const data = [...new Set(ids)].filter(Boolean).map(templateId => ({ templateId, attempts: 0 }));
    if (data.length) await jobs().createMany({ data });
  }

  async function* publishedPages(filters, options) {
    let after;
    for (;;) {
      const page = await templates().findMany({
        ...options,
        status: 'published',
        filters: { ...PUBLIC, ...filters, ...(after ? { documentId: { $gt: after } } : {}) },
        sort: 'documentId:asc',
        limit: PAGE_SIZE,
      });
      if (!page.length) return;
      yield page;
      if (page.length < PAGE_SIZE) return;
      after = page.at(-1).documentId;
    }
  }

  async function affected(field, documentId) {
    if (!documentId) return [];
    const ids = [];
    for await (const page of publishedPages({ [field]: { documentId } }, { fields: ['documentId'] })) {
      ids.push(...page.map(template => template.documentId));
    }
    return ids;
  }

  async function middleware(context, next) {
    const { uid, action, params } = context;
    const field = relationByUid.get(uid);
    if (!enabled() || !WRITE_ACTIONS.has(action) || (uid !== TEMPLATE && !field)) return next();
    if (uid === TEMPLATE && ['create', 'update', 'clone'].includes(action) && params?.status !== 'published') {
      return next();
    }

    return strapi.db.transaction(async () => {
      const documentId = params?.documentId;
      const oldIds = field && ['update', 'delete'].includes(action)
        ? await affected(field, documentId) : [];
      const result = await next();
      const currentId = result?.documentId || documentId;
      const currentIds = uid === TEMPLATE ? [currentId]
        : action === 'delete' ? [] : await affected(field, currentId);
      await enqueue([...oldIds, ...currentIds]);
      return result;
    });
  }

  async function reconcile() {
    await client.prepare();
    prepared = true;
    const indexed = await client.fingerprints();
    const changed = [];
    for await (const page of publishedPages({}, { populate })) {
      for (const template of page) {
        const { documentId, fingerprint } = project(template);
        if (indexed.get(documentId) !== fingerprint) changed.push(documentId);
        indexed.delete(documentId);
      }
    }
    // The worker checks Strapi again before deleting any document.
    await enqueue([...changed, ...indexed.keys()]);
  }

  async function syncBatch() {
    const batch = await jobs().findMany({
      where: { $or: [{ availableAt: { $null: true } }, { availableAt: { $lte: new Date() } }] },
      orderBy: { id: 'asc' }, limit: PAGE_SIZE,
    });
    if (!batch.length) return;
    const documentIds = [...new Set(batch.map(job => job.templateId))];
    const selection = batch.map(job => job.id);
    try {
      const published = await templates().findMany({
        status: 'published', filters: { ...PUBLIC, documentId: { $in: documentIds } },
        populate, limit: documentIds.length,
      });
      const remaining = new Set(documentIds);
      const documents = published.map(template => {
        remaining.delete(template.documentId);
        return project(template);
      });
      // Process visibility removals first. Both operations are safe to retry.
      await client.remove([...remaining]);
      await client.replace(documents);
      await jobs().deleteMany({ where: { id: { $in: selection } } });
    } catch (error) {
      const attempts = Math.max(...batch.map(job => job.attempts || 0)) + 1;
      const delay = Math.min(5 * 60 * 1000, 3000 * 2 ** Math.min(attempts, 8));
      await jobs().updateMany({
        where: { id: { $in: selection } },
        data: { attempts, availableAt: new Date(Date.now() + delay) },
      });
      strapi.log.warn('[Gallery search] ' + batch.length + ' update(s) will retry: ' + error.message);
    }
  }

  async function cycle() {
    await strapi.db.transaction(async ({ trx }) => {
      // PostgreSQL production may briefly run two app processes during a release.
      if (strapi.db.dialect.client === 'postgres') {
        const result = await trx.raw('SELECT pg_try_advisory_xact_lock(?) AS locked', [724639158]);
        if (!result.rows[0].locked) return;
      }
      if (Date.now() >= nextReconcile) {
        try {
          await reconcile();
          nextReconcile = Date.now() + RECONCILE_MS;
        } catch (error) {
          nextReconcile = Date.now() + 30000;
          strapi.log.warn('[Gallery search] Reconciliation will retry: ' + error.message);
        }
      }
      if (prepared) await syncBatch();
    });
  }

  function drain() {
    if (!enabled()) return Promise.resolve();
    if (!running) {
      running = Promise.resolve().then(() => {
        client ||= createClient(config());
        return cycle();
      }).finally(() => { running = null; });
    }
    return running;
  }

  return {
    middleware,
    drain,
    start() {
      if (!enabled() || timer) return;
      const tick = () => void drain().catch(error => strapi.log.warn('[Gallery search] ' + error.message));
      timer = setInterval(tick, TICK_MS);
      timer.unref();
      tick();
    },
    async stop() {
      clearInterval(timer);
      timer = null;
      await running?.catch(() => {});
    },
  };
};
