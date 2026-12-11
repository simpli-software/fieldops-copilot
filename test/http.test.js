import { describe, expect, it } from 'vitest';
import { HttpError, list } from '../src/lib/http.js';

describe('list', () => {
  it('returns an array under the key, including an empty one', () => {
    expect(list({ issues: [] }, 'issues', 'Jira search')).toEqual([]);
    expect(list({ issues: [1] }, 'issues', 'Jira search')).toEqual([1]);
  });
  it('treats a missing, null or non-array value as a failed read (502)', () => {
    for (const data of [{}, { issues: null }, { issues: {} }, { issues: 'x' }, { issues: 5 }, null, undefined, 'x']) {
      let err;
      try { list(data, 'issues', 'Jira search'); } catch (e) { err = e; }
      expect(err).toBeInstanceOf(HttpError);
      expect(err.status).toBe(502);
      expect(err.message).toBe('Jira search failed with HTTP 502');
    }
  });
});
