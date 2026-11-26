// Server-sent events (GET /api/events): how the page learns what it didn't ask for. A dictionary build's progress, a model
// download, the text reader's state, settings changed in another window, a lookup counted or a scene described through the
// overlay helper (ServerEvent in src/shared/api.ts). An idle connection costs nothing; there is no polling.
import type http from 'node:http';
import type { ServerEvent } from '../shared/api.ts';

export class Events {
  readonly #clients = new Set<http.ServerResponse>();

  subscribe(res: http.ServerResponse): void {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write(': connected\n\n');
    this.#clients.add(res);
    res.on('close', () => this.#clients.delete(res));
  }

  emit(event: ServerEvent): void {
    const data = `data: ${JSON.stringify(event)}\n\n`;
    for (const res of this.#clients) res.write(data);
  }
}
