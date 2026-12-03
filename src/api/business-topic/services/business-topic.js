'use strict';

const { createCoreService } = require('@strapi/strapi').factories;
const { localizedDisplay } = require('../utils/localization');

const uid = 'api::business-topic.business-topic';
const topicFields = ['name', 'code', 'definition', 'defaultLanguage'];

function withBreadcrumbs(topic, locale) {
  const display = locale ? localizedDisplay(topic, locale) : null;
  const breadcrumb = { documentId: topic.documentId, code: topic.code, name: display?.name ?? topic.name };
  const breadcrumbs = [];
  if (topic.parent) {
    const parent = topic.parent;
    breadcrumbs.push({
      documentId: parent.documentId,
      code: parent.code,
      name: locale ? localizedDisplay(parent, locale).name : parent.name,
    });
  }
  breadcrumbs.push(breadcrumb);
  return { ...topic, ...(display ? { display } : {}), breadcrumbs };
}

module.exports = createCoreService(uid, ({ strapi }) => ({
  async search(term, pagination, locale) {
    const contains = { $containsi: term };
    const topicMatch = {
      $or: [
        { name: contains },
        { code: contains },
        { definition: contains },
        { aliases: { tag: contains } },
        { translations: { label: contains } },
        { translations: { definition: contains } },
        { translations: { aliases: { tag: contains } } },
      ],
    };
    const resourceTopics = { $or: [topicMatch, { parent: topicMatch }] };
    const [topics, metrics, templates] = await Promise.all([
      strapi.service(uid).find({
        filters: topicMatch,
        fields: topicFields,
        populate: {
          aliases: true,
          translations: { populate: ['aliases'] },
          parent: { fields: topicFields, populate: ['translations'] },
        },
        sort: ['name:asc', 'id:asc'],
        pagination,
      }),
      strapi.service('api::metric.metric').find({
        filters: { business_topics: resourceTopics, reviewStatus: 'reviewed' },
        fields: ['name', 'code', 'slug', 'metricKey', 'abbreviation', 'definition', 'formula', 'unit', 'calculationType', 'dataType'],
        populate: ['translations'],
        sort: ['name:asc', 'id:asc'],
        pagination,
      }),
      strapi.service('api::template.template').find({
        status: 'published',
        filters: { business_topics: resourceTopics, template_status: 'public' },
        fields: ['name', 'slug', 'summary', 'language', 'product', 'publishedAt'],
        populate: { thumbnail: { fields: ['url', 'alternativeText', 'width', 'height'] } },
        sort: ['publishedAt:desc', 'id:desc'],
        pagination,
      }),
    ]);
    topics.results = topics.results.map(topic => withBreadcrumbs(topic, locale));
    return { topics, metrics, templates };
  },
}));
