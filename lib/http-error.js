'use strict';

// An error that a route sends as it is: `status`, and `body` with the text in `error`.
const httpError = (status, message, more) => Object.assign(new Error(message), { status, body: { error: message, ...more } });

module.exports = { httpError };
