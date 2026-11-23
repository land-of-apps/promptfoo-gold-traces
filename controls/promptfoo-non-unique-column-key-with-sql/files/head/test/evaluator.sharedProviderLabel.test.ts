import { randomUUID } from 'crypto';

import { beforeAll, describe, expect, it } from 'vitest';
import { evaluate } from '../src/evaluator';
import { runDbMigrations } from '../src/migrate';
import Eval from '../src/models/eval';
import { EchoProvider } from '../src/providers/echo';

import type { TestSuite } from '../src/types/index';

/**
 * Two providers configured differently but given the same display label, run
 * against one prompt and one test case. Each provider must be evaluated and
 * each must keep its own column in the results table.
 */
describe('evaluate with providers that share a label', () => {
  beforeAll(async () => {
    await runDbMigrations();
  });

  it('runs every provider and stores one result per provider', async () => {
    const fast = new EchoProvider({
      id: 'echo:fast',
      label: 'chat-model',
      config: { variant: 'fast' },
    });
    const smart = new EchoProvider({
      id: 'echo:smart',
      label: 'chat-model',
      config: { variant: 'smart' },
    });

    const testSuite: TestSuite = {
      providers: [fast, smart],
      prompts: [{ raw: 'Say {{ word }}', label: 'say-word' }],
      tests: [{ vars: { word: 'hello' } }],
    };

    const evalRecord = await Eval.create({}, testSuite.prompts, { id: randomUUID() });
    await evaluate(testSuite, evalRecord, { maxConcurrency: 1 });
    const summary = await evalRecord.toEvaluateSummary();

    // One prompt column per provider, both under the shared label.
    expect(evalRecord.prompts.map((p) => p.provider)).toEqual(['chat-model', 'chat-model']);

    // Both providers ran and both results were stored.
    expect(summary.stats.successes).toBe(2);
    expect(summary.stats.failures).toBe(0);
    expect(summary.results).toHaveLength(2);
    expect(summary.results.map((r) => r.provider.id).sort()).toEqual(['echo:fast', 'echo:smart']);

    // The results table has one row for the single test case and one column per provider.
    const table = await evalRecord.getTable();
    expect(table.head.prompts).toHaveLength(2);
    expect(table.body).toHaveLength(1);
  });

  it('keeps a filtered-out provider column empty and stores the result under its own column', async () => {
    const first = new EchoProvider({ id: 'echo:first', label: 'model-a' });
    const second = new EchoProvider({ id: 'echo:second', label: 'model-b' });

    const testSuite: TestSuite = {
      providers: [first, second],
      prompts: [{ raw: 'Say {{ word }}', label: 'say-word' }],
      // The test-level filter skips the first provider, so the only result belongs to column 1.
      tests: [{ vars: { word: 'hello' }, providers: ['model-b'] }],
    };

    const evalRecord = await Eval.create({}, testSuite.prompts, { id: randomUUID() });
    await evaluate(testSuite, evalRecord, { maxConcurrency: 1 });
    const summary = await evalRecord.toEvaluateSummary();

    expect(evalRecord.prompts.map((p) => p.provider)).toEqual(['model-a', 'model-b']);
    expect(summary.stats.successes).toBe(1);
    expect(summary.results).toHaveLength(1);
    expect(summary.results[0].provider.id).toBe('echo:second');
    expect(summary.results[0].promptIdx).toBe(1);

    const table = await evalRecord.getTable();
    expect(table.body).toHaveLength(1);
    expect(table.body[0].outputs[0]).toBeUndefined();
    expect(table.body[0].outputs[1]?.provider).toBe('model-b');
  });
});
