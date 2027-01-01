import { describe, expect, it } from 'vitest';
import { parseInternList } from '../apps/worker/src/ingest/intern-list.ts';

const page = (jobs: unknown[]) => `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { initialJobs: jobs } } })}</script>`;
const job = { id: 'a1', title: 'Firmware Intern', company: 'Acme ', location: 'Austin, TX', postedDate: Date.parse('2027-01-01T05:35:38Z'), applyUrl: 'https://jobright.ai/jobs/info/a1?utm_source=1', qualifications: '1. C' };

describe('intern-list.com', () => {
  it('reads rows, with a clean link and the real time', () => {
    expect(parseInternList(page([job]), new Date('2027-01-01T15:00:00Z'))).toEqual([{ id: 'a1', company: 'Acme', role: 'Firmware Intern', location: 'Austin, TX', url: 'https://jobright.ai/jobs/info/a1', posted_at: '2027-01-01T13:35:38.000Z', qualifications: '1. C' }]);
  });
  it('never dates a job in the future', () => {
    expect(parseInternList(page([job]), new Date('2027-01-01T10:00:00Z'))[0].posted_at).toBe('2027-01-01T10:00:00.000Z');
  });
  it('fails loudly when the page changes', () => {
    expect(() => parseInternList('<html></html>')).toThrow(/format/);
    expect(() => parseInternList(page([]))).toThrow(/format/);
  });
});
