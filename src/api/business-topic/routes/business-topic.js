'use strict';

const { createCoreRouter } = require('@strapi/strapi').factories;

module.exports = createCoreRouter('api::business-topic.business-topic', { only: ['find', 'findOne'] });
