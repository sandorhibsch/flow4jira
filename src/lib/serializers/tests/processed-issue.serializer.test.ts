import { serializeProcessedIssues, deserializeProcessedIssues } from '@/lib/serializers/processed-issue.serializer';
import { createMockProcessedIssue } from '@/lib/testutils/create-mocks';

describe('processed-issue.serializer', () => {
  test('round-trips the dates in a completed and an unfinished issue', () => {
    const finished = createMockProcessedIssue({ done: new Date('2026-08-03T00:00:00Z') });
    finished.flowHistory = [{
      stage: finished.currentStage,
      jiraStatus: finished.currentStatus,
      enteredAt: finished.created
    }];
    const unfinished = createMockProcessedIssue({ done: undefined });
    const serialized = serializeProcessedIssues([finished, unfinished]);
    expect(serialized[0].created).toBe(finished.created.toISOString());
    expect(serialized[0].done).toBe(finished.done?.toISOString());

    const [first, second] = deserializeProcessedIssues(JSON.parse(JSON.stringify(serialized)));
    expect(first.created).toEqual(finished.created);
    expect(first.done).toEqual(finished.done);
    expect(first.flowHistory[0].enteredAt).toEqual(finished.flowHistory[0]?.enteredAt);
    expect(second.created).toEqual(unfinished.created);
    expect(second.done).toBeUndefined();
  });

  test('serializes and deserializes Date fields', () => {
    const issues = [
      {
        id: 'ISS-1',
        createdAt: new Date('2020-01-01T00:00:00Z'),
        updatedAt: new Date('2020-01-02T00:00:00Z'),
        flowHistory: [{ enteredAt: new Date('2020-01-01T12:00:00Z') }]
      }
    ];

    const raw = serializeProcessedIssues(issues as any);
    expect(typeof raw[0].createdAt).toBe('string');
    expect(typeof raw[0].flowHistory[0].enteredAt).toBe('string');

    const parsed = deserializeProcessedIssues(raw);
    expect(parsed[0].createdAt instanceof Date).toBeTruthy();
    expect(parsed[0].flowHistory[0].enteredAt instanceof Date).toBeTruthy();
    expect(parsed[0].createdAt.toISOString()).toBe('2020-01-01T00:00:00.000Z');
  });
});
