import { shareTokenFrom } from '@/services/shares-api';

describe('a shared note’s link', () => {
  const token = 'aB3_dE5-fG7hI9jK1lM2nO4p';

  it('gives its code however it was pasted', () => {
    expect(shareTokenFrom(`https://api.studymeai.com/s/${token}`)).toBe(token);
    expect(shareTokenFrom(`  https://api.studymeai.com/s/${token}?ref=chat#top \n`)).toBe(token);
    expect(shareTokenFrom(`studyme://shared/${token}`)).toBe(token);
    expect(shareTokenFrom(`https://studymeai.com/shared/${token}`)).toBe(token);
    expect(shareTokenFrom(token)).toBe(token);
  });

  it('turns away anything else', () => {
    expect(shareTokenFrom('https://example.com/notes/1')).toBeNull();
    expect(shareTokenFrom('short')).toBeNull();
    expect(shareTokenFrom(`https://api.studymeai.com/s/${token}<script>`)).toBeNull();
    expect(shareTokenFrom('')).toBeNull();
  });
});
