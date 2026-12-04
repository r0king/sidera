// Lets an MCP client that only starts local programs (a "command" server) talk to Sidera.
// It reads JSON-RPC lines on stdin, forwards each to Sidera's /mcp endpoint, and prints the answers.
//
//   SIDERA_TOKEN=sdt_... SIDERA_URL=https://<your-machine>.<your-tailnet>.ts.net node scripts/mcp-stdio.ts
// SIDERA_URL defaults to http://localhost:4680.
import { createInterface } from 'node:readline';

const base = (process.env.SIDERA_URL ?? 'http://localhost:4680').replace(/\/+$/, '');
const token = process.env.SIDERA_TOKEN;
if (!token) {
  console.error('Set SIDERA_TOKEN to an API token (Sidera > More > Security).');
  process.exit(1);
}

const rl = createInterface({ input: process.stdin });
let pending = 0;
let closed = false;
const done = () => { if (closed && pending === 0) process.exit(0); };

rl.on('line', async (line) => {
  if (!line.trim()) return;
  pending++;
  try {
    const res = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Bearer ${token}` },
      body: line,
    });
    const text = await res.text();
    if (text.trim()) process.stdout.write(text.replace(/\r?\n/g, ' ') + '\n');
    else if (!res.ok) throw new Error(`Sidera answered ${res.status}`);
  } catch (e) {
    let id: unknown = null;
    try { id = JSON.parse(line).id ?? null; } catch { /* not JSON */ }
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: (e as Error).message } }) + '\n');
  } finally {
    pending--;
    done();
  }
});
rl.on('close', () => { closed = true; done(); });
