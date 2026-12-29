import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import type { Provider } from '@earendil-works/pi-ai/models';
import type { ModelRef } from '@earendil-works/pi-durable';

// Test-only seam: npm run build compiles test/support/scripted.ts into the
// ignored dist-test directory for the offline suite. The package archive does
// not include dist-test, so the installed program has no fixture provider and
// refuses an unsupported scripted model reference.
type TestProvider = {
  ref: ModelRef;
  create(): Provider;
};

const testProviderPath = fileURLToPath(
  new URL('../../dist-test/scripted.js', import.meta.url),
);
let loaded: TestProvider | undefined;
if (existsSync(testProviderPath)) {
  const candidate = createRequire(import.meta.url)(testProviderPath) as {
    scriptedRef?: ModelRef;
    scriptedProvider?: () => Provider;
  };
  if (
    !candidate ||
    !candidate.scriptedRef ||
    typeof candidate.scriptedRef.provider !== 'string' ||
    typeof candidate.scriptedRef.modelId !== 'string' ||
    typeof candidate.scriptedProvider !== 'function'
  )
    throw new Error('compiled test provider module is invalid');
  loaded = {
    ref: candidate.scriptedRef,
    create: candidate.scriptedProvider,
  };
}

export const optionalTestProvider = loaded;

export function isOptionalTestProvider(provider: string, modelId?: string) {
  return Boolean(
    loaded &&
    loaded.ref.provider === provider &&
    (modelId === undefined || loaded.ref.modelId === modelId),
  );
}
