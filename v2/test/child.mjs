import { main } from '../dist/cli.js';

// The parent keeps stdin open so a paused child stays alive until SIGKILL.
if (process.env.HC_TEST_NETWORK === 'deny') {
  globalThis.fetch = async () => {
    process.stderr.write('NETWORK_ATTEMPT\n');
    if (process.env.HC_TEST_PAUSE === 'fetch') {
      process.stdout.write('BOUNDARY fetch\n');
      process.stdin.resume();
      return new Promise(() => {});
    }
    return new Response(
      JSON.stringify({ error: { message: 'fixture provider error' } }),
      { status: 400 },
    );
  };
}
process.exitCode = await main(process.argv.slice(2), async (step) => {
  if (step !== process.env.HC_TEST_PAUSE) return;
  process.stdout.write(`BOUNDARY ${step}\n`);
  process.stdin.resume();
  await new Promise(() => {});
});
