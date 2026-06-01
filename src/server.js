import http from 'node:http';
import { URL } from 'node:url';
import { buildApp } from '../lib/app.js';
import { loadLocalEnv } from '../lib/env.js';

loadLocalEnv();

const port = Number(process.env.PORT || 3001);
const app = buildApp();

const server = http.createServer(async (req, res) => {
  try {
    await app.handle(req, res);
  } catch (error) {
    const status = error.statusCode || 500;
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        error: error.message || 'Internal Server Error',
      }),
    );
  }
});

server.listen(port, () => {
  const baseUrl = new URL(`http://localhost:${port}`);
  console.log(`markov-chains-service listening on ${baseUrl.toString()}`);
});
