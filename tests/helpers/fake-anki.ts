// A fake AnkiConnect on a free local port: answers each action from `handlers` and logs every request.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';

export interface AnkiRequest {
  action: string;
  version: number;
  params: Record<string, unknown>;
}

export type Handlers = Record<
  string,
  (params: Record<string, unknown>) => unknown
>;

export interface FakeAnki {
  url: string;
  requests: AnkiRequest[];
  /** The params of every request for `action`. */
  calls(action: string): Record<string, unknown>[];
}

export async function fakeAnki(
  t: TestContext,
  handlers: Handlers,
): Promise<FakeAnki> {
  const requests: AnkiRequest[] = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      const r = JSON.parse(body) as AnkiRequest;
      requests.push(r);
      const handler = handlers[r.action];
      let out: { result: unknown; error: string | null };
      try {
        out = handler
          ? { result: handler(r.params), error: null }
          : { result: null, error: `unsupported action ${r.action}` };
      } catch (e) {
        out = { result: null, error: (e as Error).message };
      }
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(out));
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    calls: action =>
      requests.filter(r => r.action === action).map(r => r.params),
  };
}
