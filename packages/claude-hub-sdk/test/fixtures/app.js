const http = require('node:http');
const path = require('node:path');
const express = require('express');
const { listen } = require('../../../../test/helpers/free-port');
const { mount } = require('../../src/server');

const app = express();
mount(app);
app.use(express.static(path.join(__dirname, 'public')));
listen(http.createServer(app)).then((port) => process.send({ type: 'port', port }));
