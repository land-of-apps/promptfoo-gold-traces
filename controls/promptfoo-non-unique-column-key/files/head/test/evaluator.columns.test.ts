import { randomUUID } from 'crypto';

import { beforeAll, describe, expect, it } from 'vitest';
import { evaluate } from '../src/evaluator';
import { runDbMigrations } from '../src/migrate';
import Eval from '../src/models/eval';
import { EchoProvider } from '../src/providers/echo';

import type { TestSuite } from '../src/types/index';

/**
 * Where a result lands in the results table.
 *
 * Each result carries a column number (promptIdx). The table shows one column per
 * provider and prompt pair, and a person reading it expects every pair that ran to
 * have its own column. These tests use the real prompt id function and the built-in
 * echo provider, write to the (in-memory SQLite) database, and read the table back.
 * test/evaluator.test.ts replaces the prompt id function with a stub, so it cannot
 * cover this.
 */
describe('results table columns', () => {
  beforeAll(async () => {
    await runDbMigrations();
  });

  async function run(testSuite: TestSuite) {
    const evalRecord = await Eval.create({}, testSuite.prompts, { id: randomUUID() });
    await evaluate(testSuite, evalRecord, { maxConcurrency: 1 });
    const summary = await evalRecord.toEvaluateSummary();
    const table = await evalRecord.getTable();
    return { evalRecord, summary, table };
  }

  it('runs both providers that share a label and reads both results back through the table', async () => {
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
    const { evalRecord, summary, table } = await run({
      providers: [fast, smart],
      prompts: [{ raw: 'Say {{ word }}', label: 'say-word' }],
      tests: [{ vars: { word: 'hello' } }],
    });

    expect(evalRecord.prompts.map((p) => p.provider)).toEqual(['chat-model', 'chat-model']);
    expect(summary.stats.successes).toBe(2);
    expect(summary.results).toHaveLength(2);
    expect(summary.results.map((r) => r.provider.id).sort()).toEqual(['echo:fast', 'echo:smart']);
    expect(table.head.prompts).toHaveLength(2);
    expect(table.body).toHaveLength(1);
  });

  it('stores one result per provider under its own column when two providers share a label', async () => {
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
    const { summary, table } = await run({
      providers: [fast, smart],
      prompts: [{ raw: 'Say {{ word }}', label: 'say-word' }],
      tests: [{ vars: { word: 'hello' } }],
    });

    expect(summary.results.map((r) => r.promptIdx).sort()).toEqual([0, 1]);
    expect(table.body[0].outputs.filter(Boolean)).toHaveLength(2);
  });

  it('stores one result per prompt under its own column when two prompts share a label', async () => {
    const provider = new EchoProvider({ id: 'echo:one', label: 'chat-model' });
    const { summary, table } = await run({
      providers: [provider],
      prompts: [
        { raw: 'Say {{ word }}', label: 'same-label' },
        { raw: 'Shout {{ word }}', label: 'same-label' },
      ],
      tests: [{ vars: { word: 'hello' } }],
    });

    expect(summary.results.map((r) => r.promptIdx).sort()).toEqual([0, 1]);
    expect(table.body[0].outputs.filter(Boolean)).toHaveLength(2);
  });

  it('stores the result under the second column when a test-level filter skips the first provider', async () => {
    const first = new EchoProvider({ id: 'echo:first', label: 'model-a' });
    const second = new EchoProvider({ id: 'echo:second', label: 'model-b' });
    const { summary, table } = await run({
      providers: [first, second],
      prompts: [{ raw: 'Say {{ word }}', label: 'say-word' }],
      tests: [{ vars: { word: 'hello' }, providers: ['model-b'] }],
    });

    expect(summary.results).toHaveLength(1);
    expect(summary.results[0].provider.id).toBe('echo:second');
    expect(summary.results[0].promptIdx).toBe(1);
    expect(table.body[0].outputs[0]).toBeUndefined();
    expect(table.body[0].outputs[1]?.provider).toBe('model-b');
  });
});
