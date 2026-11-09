// Server-sent events: lets the page show results that were triggered outside it (the desktop overlay's hotkeys).
// An idle SSE connection costs nothing; there is no polling.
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
