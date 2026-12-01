// The window buttons at the end of the app bar. The launcher's own window (native/launcher/AppWindow.cs, WebView2) has
// no title bar: these buttons post "minimize" / "maximize" / "close" to it over WebView2's message channel, and it
// answers "maximized" / "normal". In any other window there is no channel and they stay hidden (style.css .own-window).
// "yield-focus" lets another program come to the front (Anki's browser, opened from a popup).

interface WebViewChannel {
  postMessage(message: string): void;
  addEventListener(
    type: 'message',
    listener: (e: MessageEvent<unknown>) => void,
  ): void;
}

const MAXIMIZE = '<rect x=".5" y=".5" width="9" height="9"/>';
const RESTORE =
  '<path d="M2.5 2.5V.5h7v7h-2"/><rect x=".5" y="2.5" width="7" height="7"/>';

/** The launcher window's message channel; undefined in any other window. */
const appWindow = (): WebViewChannel | undefined =>
  (window as unknown as { chrome?: { webview?: WebViewChannel } }).chrome
    ?.webview;

/** Windows lets only the program in front bring another one forward: the app window allows it (no-op elsewhere). */
export function yieldFocus(): void {
  appWindow()?.postMessage('yield-focus');
}

export function windowButtons(caption: HTMLElement): void {
  const channel = appWindow();
  if (!channel) return;
  for (const button of caption.querySelectorAll<HTMLButtonElement>(
    '[data-window]',
  )) {
    button.addEventListener('click', () =>
      channel.postMessage(button.dataset.window ?? ''),
    );
  }
  const maximize = caption.querySelector<HTMLButtonElement>(
    '[data-window="maximize"]',
  );
  const icon = maximize?.querySelector('svg');
  if (!maximize || !icon) return;
  channel.addEventListener('message', e => {
    if (e.data !== 'maximized' && e.data !== 'normal') return;
    const maximized = e.data === 'maximized';
    icon.innerHTML = maximized ? RESTORE : MAXIMIZE;
    maximize.title = maximized ? 'Restore' : 'Maximize';
  });
}
