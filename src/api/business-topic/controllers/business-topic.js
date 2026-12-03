'use strict';

const { createCoreController } = require('@strapi/strapi').factories;
const { page } = require('../../gallery/utils/validation');
const { parseLocale } = require('../utils/localization');

const uid = 'api::business-topic.business-topic';

module.exports = createCoreController(uid, ({ strapi }) => ({
  async search(ctx) {
    const term = typeof ctx.query.q === 'string' ? ctx.query.q.trim() : '';
    if (!term || term.length > 200) return ctx.badRequest('q must contain 1–200 characters');
    const locale = parseLocale(ctx.query.locale);
    if (ctx.query.locale !== undefined && !locale) return ctx.badRequest('locale must be a valid language tag');
    const pagination = {
      page: page(ctx.query.page, 1, 100000),
      pageSize: page(ctx.query.pageSize, 20, 50),
    };
    ctx.body = { data: await strapi.service(uid).search(term, pagination, locale) };
  },
}));
