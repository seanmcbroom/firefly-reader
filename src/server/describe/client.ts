// The Claude API client, shared by scene descriptions and card translations.
import Anthropic from '@anthropic-ai/sdk';

let client: Anthropic | null = null;
let clientKey: string | null = null;

/** A client for the saved key, or (no saved key) one that reads ANTHROPIC_API_KEY from the environment. */
export function clientFor(key: string | null): Anthropic {
  if (!client || clientKey !== key) {
    client = key ? new Anthropic({ apiKey: key }) : new Anthropic();
    clientKey = key;
  }
  return client;
}
