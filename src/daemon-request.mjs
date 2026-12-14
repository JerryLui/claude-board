import http from 'node:http';
import { readSecret, SECRET_HEADER } from './secret.mjs';

const REQUEST_TIMEOUT_MS = 10_000;

/** One request to the daemon on `port`, holding the local secret, `body` sent as JSON when
 * given. Resolves `{ status, json }` for any HTTP answer, `json` null when the answer does not
 * parse; rejects when the daemon cannot be reached or does not answer in time. */
export function daemonRequest(port, { method, path, body }) {
  return new Promise((resolve, reject) => {
    const secret = readSecret();
    const payload = body === undefined ? null : JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1',
      port,
      path,
      method,
      agent: false,
      timeout: REQUEST_TIMEOUT_MS,
      headers: {
        host: `127.0.0.1:${port}`,
        ...(payload !== null ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } : {}),
        ...(secret ? { [SECRET_HEADER]: secret } : {}),
      },
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
        resolve({ status: res.statusCode, json });
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error(`no answer within ${REQUEST_TIMEOUT_MS}ms`)));
    req.on('error', reject);
    req.end(payload ?? undefined);
  });
}
