import { firstName, greeting } from '../greeting';

const at = (hour: number) => new Date(2026, 11, 7, hour, 30);

describe('greeting', () => {
  it('follows the time of day', () => {
    expect(greeting(at(2))).toBe('Up late 🦉');
    expect(greeting(at(8))).toBe('Good morning ☀️');
    expect(greeting(at(13))).toBe('Good afternoon 👋');
    expect(greeting(at(20))).toBe('Good evening 🌙');
  });

  it('uses the name when there is one', () => {
    expect(greeting(at(8), 'Sam')).toBe('Good morning, Sam ☀️');
    expect(greeting(at(8), null)).toBe('Good morning ☀️');
  });
});

describe('firstName', () => {
  it('takes the first word of a name', () => {
    expect(firstName('  Sam Lee ')).toBe('Sam');
    expect(firstName('')).toBeNull();
    expect(firstName(undefined)).toBeNull();
  });
});
