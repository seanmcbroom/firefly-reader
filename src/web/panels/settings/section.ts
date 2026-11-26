// What the Settings sections share: loading a setting from the server, and saving a change and showing the server's answer.
import { errorMessage } from '../../../shared/api.ts';
import { api, flash } from '../../lib/util.ts';

/** GET `url` and draw what it answers. A failure (the server unreachable) leaves what is shown. */
export async function load<T>(
  url: string,
  render: (value: T) => void,
): Promise<void> {
  try {
    render(await api<T>(url));
  } catch {
    /* leave what is shown */
  }
}

/** POST `json` to `url` and draw the server's answer. A failure flashes `${failed}: <why>`; returns whether it worked. */
export async function save<T>(
  url: string,
  json: unknown,
  render: (value: T) => void,
  failed = 'Could not save',
): Promise<boolean> {
  try {
    render(await api<T>(url, { json }));
    return true;
  } catch (e) {
    flash(`${failed}: ${errorMessage(e)}`, true);
    return false;
  }
}
