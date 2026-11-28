import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');

const PORT = Number(process.env.PORT) || 3000;

// In-memory note store, seeded with one note.
let notes = [{ id: 1, text: 'first' }];
let nextId = 2;

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return null;
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);

  // GET /api/notes — list all notes
  if (req.method === 'GET' && url.pathname === '/api/notes') {
    return sendJson(res, 200, notes);
  }

  // POST /api/notes — create a note from JSON body {text}
  if (req.method === 'POST' && url.pathname === '/api/notes') {
    const body = await readJsonBody(req);
    if (body === null || typeof body.text !== 'string' || body.text.trim() === '') {
      return sendJson(res, 400, { error: 'Request body must be JSON with a non-empty "text" string.' });
    }
    const note = { id: nextId++, text: body.text.trim() };
    notes.push(note);
    return sendJson(res, 201, note);
  }

  // Serve static files from public/ (default: index.html at /)
  if (req.method === 'GET') {
    const rel = url.pathname === '/' ? '/index.html' : url.pathname;
    const safePath = path.normalize(rel).replace(/^([.][.][/\\])+/, '');
    const filePath = path.join(PUBLIC_DIR, safePath);
    if (!filePath.startsWith(PUBLIC_DIR)) {
      return sendJson(res, 403, { error: 'Forbidden' });
    }
    try {
      const data = await readFile(filePath);
      const ext = path.extname(filePath).toLowerCase();
      const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
      res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream' });
      return res.end(data);
    } catch {
      return sendJson(res, 404, { error: 'Not found' });
    }
  }

  sendJson(res, 404, { error: 'Not found' });
});

server.listen(PORT, () => {
  console.log(`Task-notes server listening on http://localhost:${PORT}`);
});
