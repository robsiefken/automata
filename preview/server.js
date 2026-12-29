'use strict';

// Small static server for the browser preview of the Automata UI.
// It serves the real renderer files from src/renderer plus preview/index.html
// and preview/desk-mock.js (a fake window.desk bridge with sample data).
// This is only for looking at the UI in a browser. The real app runs in Electron.

const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');

const PORT = Number(process.env.PORT || 4173);
const previewDir = __dirname;
const rendererDir = path.resolve(__dirname, '..', 'src', 'renderer');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
};

async function sendFile(res, filePath) {
  try {
    const data = await fs.readFile(filePath);
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(filePath).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const pathname = decodeURIComponent(url.pathname);
  if (pathname === '/' || pathname === '/index.html') return sendFile(res, path.join(previewDir, 'index.html'));
  if (pathname === '/desk-mock.js') return sendFile(res, path.join(previewDir, 'desk-mock.js'));
  // Everything else comes from the real renderer folder (app.js, sections, styles.css).
  const target = path.resolve(rendererDir, `.${pathname}`);
  if (!target.startsWith(rendererDir + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }
  return sendFile(res, target);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Automata preview on http://0.0.0.0:${PORT}`);
});
