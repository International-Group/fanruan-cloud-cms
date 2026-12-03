'use strict';

module.exports = {
  routes: [{
    method: 'GET',
    path: '/business-topics/search',
    handler: 'business-topic.search',
    config: {
      auth: {
        scope: [
          'api::business-topic.business-topic.find',
          'api::metric.metric.find',
          'api::template.template.find',
        ],
      },
    },
  }],
};
