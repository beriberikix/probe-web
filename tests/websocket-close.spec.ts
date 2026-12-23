import { expect, test, type Page } from '@playwright/test';

declare global {
  interface Window {
    /** The stand-in server's switches, see {@link serve}. */
    fakeServe: { mute: boolean; drop: () => void };
  }
}

/**
 * Stand in for `probe-rs serve`: replace the page's `WebSocket` with one that does the server's
 * side of the token handshake and then passes messages on to the fake-probe worker.
 */
async function serve(page: Page, token: string) {
  await page.goto('/?idle=1');
  await page.evaluate(async (token) => {
    const { createFakeLocalWorker } = await import(/* @vite-ignore */ '/@id/@probe-web/client/testing/worker' as string);
    // Like a real server, be up before anyone connects: the client allows only 500 ms for the
    // first answer, and the worker can take longer than that to load.
    const worker = createFakeLocalWorker() as Worker;
    await new Promise<void>((resolve) => {
      worker.onmessage = (e) => { if (e.data === 'ready') resolve(); };
      worker.postMessage('ping');
    });
    const frame = (message: Uint8Array) => {
      const out = new Uint8Array(4 + message.length);
      new DataView(out.buffer).setUint32(0, message.length, true);
      out.set(message, 4);
      return out.buffer;
    };
    const challenge = btoa('a challenge');
    window.fakeServe = { mute: false, drop: () => {} };

    window.WebSocket = class {
      binaryType = 'blob';
      onopen?: (e: Event) => void;
      onmessage?: (e: MessageEvent) => void;
      onclose?: (e: CloseEvent) => void;
      private authenticated = false;

      constructor(_url: string, readonly protocol: string) {
        window.fakeServe.drop = () => this.end(1006);
        setTimeout(() => {
          this.onopen?.(new Event('open'));
          this.deliver(new TextEncoder().encode(challenge));
        });
      }

      private deliver(message: Uint8Array) {
        this.onmessage?.(new MessageEvent('message', { data: frame(message) }));
      }

      private end(code: number) {
        worker.terminate();
        this.onclose?.(new CloseEvent('close', { code }));
      }

      send(data: Uint8Array) {
        const message = data.slice(4);
        if (this.authenticated) worker.postMessage(message);
        else void this.authenticate(message);
      }

      private async authenticate(response: Uint8Array) {
        this.authenticated = true;
        worker.onmessage = (e) => {
          if (typeof e.data !== 'string' && !window.fakeServe.mute) this.deliver(new Uint8Array(e.data));
        };
        const want = new Uint8Array(await crypto.subtle.digest('SHA-512', new TextEncoder().encode(challenge + token)));
        if (!want.every((byte, i) => byte === response[i])) return this.end(1005);
      }

      close() {
        this.end(1000);
      }
    } as unknown as typeof WebSocket;
  }, token);
  await page.locator('input[name=transport][value=websocket]').check({ force: true });
}

async function connect(page: Page, token: string) {
  await page.locator('#ws-token').fill(token);
  await page.locator('#connect').click();
}

test('a wrong token is reported', async ({ page }) => {
  await serve(page, 'right');
  await connect(page, 'wrong');
  await expect(page.locator('#conn-status')).toContainText('wrong token', { timeout: 10_000 });
});

test('a server that goes away fails the calls in flight and later ones', async ({ page }) => {
  test.slow();
  await serve(page, 'right');
  await connect(page, 'right');
  await expect(page.locator('#conn-status')).toHaveText('connected (websocket)', { timeout: 45_000 });

  const outcome = await page.evaluate(async () => {
    const { client } = document.querySelector('#picker') as unknown as { client: { listProbes(): Promise<unknown[]> } };
    const settle = (call: Promise<unknown>) =>
      Promise.race([
        call.then(() => 'resolved', (e: { kind?: string }) => e.kind),
        new Promise((resolve) => setTimeout(() => resolve('still waiting'), 5_000)),
      ]);
    const before = await settle(client.listProbes());
    window.fakeServe.mute = true;
    const inFlight = settle(client.listProbes());
    await new Promise((resolve) => setTimeout(resolve, 200));
    window.fakeServe.drop();
    return { before, inFlight: await inFlight, later: await settle(client.listProbes()) };
  });
  expect(outcome).toEqual({ before: 'resolved', inFlight: 'transport', later: 'transport' });
});
