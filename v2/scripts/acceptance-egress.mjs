// Loaded only by the synthetic benchmark gateway. Inspect request bodies in
// memory. Never log the body, request headers, or the OpenRouter credential.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';

const path = process.env.HC_ACCEPTANCE_PROBE;
delete process.env.HC_ACCEPTANCE_PROBE;
const send = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (
    existsSync(path + '.values') &&
    url.hostname === 'openrouter.ai' &&
    url.pathname.endsWith('/chat/completions')
  ) {
    const body =
      init?.body ??
      (input instanceof Request ? await input.clone().text() : undefined);
    const messages =
      typeof body === 'string' ? JSON.parse(body).messages : undefined;
    const clean =
      Array.isArray(messages) &&
      messages.length > 0 &&
      JSON.parse(readFileSync(path + '.values', 'utf8')).every(
        (value) => !body.toLowerCase().includes(value),
      );
    appendFileSync(path, JSON.stringify(clean) + '\n');
    if (!clean)
      throw new Error('Unverified or suppressed memory in synthetic request');
  }
  return send(input, init);
};
