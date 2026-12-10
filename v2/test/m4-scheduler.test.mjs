import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { test } from 'node:test';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import {
  createRegistry,
  defineExtension,
  defineTask,
  Harness,
} from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';

const start = Date.parse('2026-01-01T12:00:00Z');
const deadline = start + 60_000;

function fakeClock() {
  let now = start;
  const timers = new Map();
  return {
    now: () => now,
    setTimer(callback, delay, { background }) {
      if (background) return;
      const key = Symbol();
      timers.set(key, { callback, at: now + delay });
      return () => timers.delete(key);
    },
    advanceTo(at) {
      assert.ok(at >= now);
      now = at;
      for (const [key, timer] of timers) {
        if (timer.at <= now) {
          timers.delete(key);
          timer.callback();
        }
      }
    },
    deadlines: () => [...timers.values()].map(({ at }) => at),
  };
}

function scheduler(t, clock) {
  const dir = mkdtempSync(join(tmpdir(), 'hc-m4-scheduler-'));
  const phases = [];
  const task = defineTask({
    name: 'hermitcrab.scheduler-spike',
    version: 1,
    initial: () => ({ phase: 'sleep' }),
    phases: {
      sleep: (task, runtime, context) => {
        phases.push(['sleep', task.id]);
        return runtime.sleepUntil(task.input.at, { phase: 'due' }, context);
      },
      due: (task, runtime, context) => {
        phases.push(['due', task.id]);
        return runtime.commit(
          () => ({
            status: 'terminal',
            outcome: { status: 'completed', result: runtime.now() },
          }),
          context,
        );
      },
    },
    abort: (task, runtime, context) => {
      phases.push(['abort', task.id, task.abortReason]);
      return runtime.commit(
        () => ({ status: 'terminal', outcome: { status: 'aborted' } }),
        context,
      );
    },
  });
  let harness;
  const close = async () => {
    await harness?.close(ctx);
    harness = undefined;
  };
  t.after(async () => {
    try {
      await close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  return {
    phases,
    close,
    async open(onWake) {
      assert.equal(harness, undefined);
      const registry = createRegistry();
      registry.install(
        defineExtension({ name: 'scheduler-spike', tasks: [task] }),
      );
      const storage = await openNodeSqliteStorage(join(dir, 'tasks.sqlite'));
      try {
        harness = await Harness.open(
          storage,
          {
            models: createModels(),
            registry,
            now: clock.now,
            setTimer: clock.setTimer,
            onWake,
          },
          ctx,
        );
        return harness;
      } catch (error) {
        await storage.close(ctx);
        throw error;
      }
    },
    async create(abandonOnRestart = false) {
      const conversation = await harness.root(ctx);
      return conversation.commit(
        (tx) =>
          tx.createTask(
            task,
            { at: deadline },
            {
              ownership: { kind: 'conversation' },
              background: true,
              abandonOnRestart,
            },
          ),
        ctx,
      );
    },
    async sleeping(ids) {
      // Let Pi's scheduling passes commit before inspecting the stored state.
      for (let i = 0; i < 100; ++i) {
        const { tasks } = await harness.inspect(ctx);
        if (
          tasks.length === ids.length &&
          tasks.every(({ state }) => state.kind === 'sleeping')
        ) {
          assert.deepEqual(
            tasks.map(({ record, state }) => [record.id, state.until]).sort(),
            ids.map((id) => [id, deadline]).sort(),
          );
          return;
        }
        await setImmediate();
      }
      assert.fail('Pi tasks did not reach their stored sleep');
    },
  };
}

test(
  'SQLite restart preserves the sleep checkpoint and aborts only opted-in tasks',
  { timeout: 5000 },
  async (t) => {
    const clock = fakeClock();
    const spike = scheduler(t, clock);
    let harness = await spike.open(() => {});
    const kept = await spike.create();
    const abandoned = await spike.create(true);
    harness.resume();
    await spike.sleeping([kept, abandoned]);
    assert.deepEqual(harness.wake(), { active: false, at: deadline });
    const firstPhases = [...spike.phases];
    await spike.close();

    clock.advanceTo(deadline - 1);
    harness = await spike.open(() => {});
    assert.deepEqual(
      (await harness.waitForTask(abandoned, ctx)).state.outcome,
      { status: 'aborted' },
    );
    await spike.sleeping([kept]);
    assert.deepEqual(harness.wake(), { active: false, at: deadline });
    assert.deepEqual(clock.deadlines(), []); // onWake leaves wakeups with the host.
    assert.deepEqual(spike.phases, [
      ...firstPhases,
      ['abort', abandoned, 'restart'],
    ]);
    await spike.close();

    clock.advanceTo(deadline + 1);
    const idle = Promise.withResolvers();
    harness = await spike.open((wake) => {
      if (!wake.active && wake.at === undefined) idle.resolve();
    });
    assert.equal(harness.wake().active, true);
    harness.resume();
    const outcome = { status: 'completed', result: deadline + 1 };
    assert.deepEqual(
      (await harness.waitForTask(kept, ctx)).state.outcome,
      outcome,
    );
    await idle.promise;
    assert.deepEqual(harness.wake(), { active: false });
    await spike.close();

    harness = await spike.open(() => {});
    assert.deepEqual(
      (await harness.waitForTask(kept, ctx)).state.outcome,
      outcome,
    );
    assert.deepEqual(spike.phases, [
      ...firstPhases,
      ['abort', abandoned, 'restart'],
      ['due', kept],
    ]);
  },
);

test(
  'without onWake Pi arms the injected timer to resume due work',
  { timeout: 5000 },
  async (t) => {
    const clock = fakeClock();
    const spike = scheduler(t, clock);
    const harness = await spike.open();
    const id = await spike.create();
    harness.resume();
    await spike.sleeping([id]);
    await setImmediate();
    assert.deepEqual(clock.deadlines(), [deadline]);
    clock.advanceTo(deadline - 1);
    await setImmediate();
    assert.deepEqual(spike.phases, [['sleep', id]]);
    clock.advanceTo(deadline);
    // getTask is read-only. Don't call waitForTask here: it enables scheduling
    // and could mask a timer that didn't wake Pi.
    for (let i = 0; i < 100; ++i) {
      const { state } = await harness.getTask(id, ctx);
      if (state.status === 'terminal') {
        assert.deepEqual(state.outcome, {
          status: 'completed',
          result: deadline,
        });
        return;
      }
      await setImmediate();
    }
    assert.fail('the injected timer did not wake the task');
  },
);
