'use strict';

const { createCoreRouter } = require('@strapi/strapi').factories;

module.exports = createCoreRouter('api::industry.industry', { only: ['find', 'findOne'] });
