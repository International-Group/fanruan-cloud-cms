'use strict';

const { createCoreRouter } = require('@strapi/strapi').factories;

module.exports = uid => createCoreRouter(uid, {
  config: {
    create: { policies: ['global::require-api-token'] },
    update: { policies: ['global::require-api-token'] },
    delete: { policies: ['global::require-api-token'] },
  },
});
