'use strict';
const userBehaviorQueue = require('./api/user-behavior/utils/user-behavior-queue');
const { createSlugHistoryMiddleware } = require('./api/template/utils/slug-history');
const { createSolutionPagePathMiddleware } = require('./api/solution-page/utils/path');
const { createBusinessTopicHierarchyMiddleware } = require('./api/business-topic/utils/hierarchy');
const initializeDoraLibrary = require('./api/dora-scenario/utils/initialize');
const reserveSchemaTables = require('./utils/reserve-schema-tables');

module.exports = {
  /**
   * An asynchronous register function that runs before
   * your application is initialized.
   *
   * This gives you an opportunity to extend code.
   */
  register({ strapi }) {
    strapi.documents.use((context, next) => strapi.service('api::gallery.search-sync').middleware(context, next));
    strapi.documents.use(createSlugHistoryMiddleware(strapi));
    strapi.documents.use(createSolutionPagePathMiddleware(strapi));
    strapi.documents.use(createBusinessTopicHierarchyMiddleware(strapi));
    strapi.documents.use((context, next) => strapi.service('api::gallery.creator-operations').middleware(context, next));
    strapi.documents.use((context, next) => strapi.service('api::gallery.versions').middleware(context, next));
  },

  /**
   * An asynchronous bootstrap function that runs before
   * your application gets started.
   *
   * This gives you an opportunity to set up your data model,
   * run jobs, or perform some special logic.
   */
  async bootstrap({ strapi }) {
    // Example content is initialized explicitly with scripts/seed.js, never on server startup.
    await strapi.service('api::gallery.creator-operations').initialize();
    await strapi.service('api::gallery.versions').initialize();
    await initializeDoraLibrary(strapi);
    await reserveSchemaTables(strapi, 'solution_pages');
    await reserveSchemaTables(strapi, 'customer_interviews');
    await reserveSchemaTables(strapi, 'customer_interview_industries');
    await reserveSchemaTables(strapi, 'blog_');
    await reserveSchemaTables(strapi, 'gallery_search_');
    userBehaviorQueue.start(strapi);
    strapi.service('api::gallery.notifications').start();
    strapi.service('api::gallery.search-sync').start();
  },

  async destroy({ strapi }) {
    await strapi.service('api::gallery.search-sync').stop();
    await strapi.service('api::gallery.notifications').stop();
    await userBehaviorQueue.stop();
  },
};
