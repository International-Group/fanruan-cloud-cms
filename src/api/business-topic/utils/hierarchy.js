'use strict';

const { errors } = require('@strapi/utils');

const UID = 'api::business-topic.business-topic';
const hierarchyActions = new Set(['create', 'update', 'clone']);

function createBusinessTopicHierarchyMiddleware(strapi) {
  return async (context, next) => {
    if (context.uid !== UID || !hierarchyActions.has(context.action)) return next();
    if (context.action !== 'clone' && context.params?.data?.parent === undefined) return next();

    return strapi.db.transaction(async ({ trx }) => {
      // Serialize hierarchy writes before changing the graph on servers with concurrent writers.
      const dialect = strapi.db.dialect.client;
      if (dialect === 'postgres') {
        await trx.raw('SELECT pg_advisory_xact_lock(hashtext(?))', [UID]);
      } else if (dialect === 'mysql') {
        await trx(strapi.db.metadata.get(UID).tableName).select('id').orderBy('id').forUpdate();
      }

      const result = await next();
      const entries = context.action === 'clone' ? result.entries : (result ? [result] : []);
      const topics = strapi.db.query(UID);
      // Inspect Strapi's resolved relations so set, connect and disconnect use the same rules.
      for (const { id } of entries) {
        const topic = await topics.findOne({ where: { id }, populate: { parent: { populate: { parent: true } } } });
        if (!topic?.parent) continue;
        if (topic.parent.id === id) throw new errors.ValidationError('A business topic cannot be its own parent.');
        if (topic.parent.parent || await topics.count({ where: { parent: { id } } })) {
          throw new errors.ValidationError('Business topics support only a parent and one level of children.');
        }
      }
      return result;
    });
  };
}

module.exports = { createBusinessTopicHierarchyMiddleware };
