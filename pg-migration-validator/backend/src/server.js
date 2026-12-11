import './env.js';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import { setBootstrap, closeAll } from './db/connections.js';
import { bootstrap } from './db/bootstrap.js';
import { apiRouter } from './routes/index.js';

setBootstrap(bootstrap);

const app = express();
app.use(cors());
app.use(express.json({ limit: '2mb' }));

app.get('/health', (req, res) => res.json({ ok: true }));
app.use('/api', apiRouter());

// Serve the built frontend when it exists (production: one process, one port).
const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../frontend/dist');
if (fs.existsSync(dist)) {
  app.use(express.static(dist));
  app.get(/^(?!\/api).*/, (req, res) => res.sendFile(path.join(dist, 'index.html')));
}

app.use('/api', (req, res) => res.status(404).json({ error: `No route for ${req.method} ${req.originalUrl}` }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const status = err.status || (err.type === 'entity.parse.failed' ? 400 : 500);
  if (status >= 500) console.error(err);
  res.status(status).json({ error: err.message, ...(err.fields ? { fields: err.fields } : {}) });
});

const port = Number(process.env.PORT || 4000);
const server = app.listen(port, () => console.log(`PG Migration Validator API listening on http://localhost:${port}`));

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    server.close();
    await closeAll();
    process.exit(0);
  });
}
