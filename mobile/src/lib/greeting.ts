/** Home's greeting, by the time of day: "Good evening, Sam 🌙". */
export function greeting(now: Date, name?: string | null): string {
  const hour = now.getHours();
  const [words, emoji] =
    hour < 5 ? ['Up late', '🦉'] : hour < 12 ? ['Good morning', '☀️'] : hour < 17 ? ['Good afternoon', '👋'] : ['Good evening', '🌙'];
  return name ? `${words}, ${name} ${emoji}` : `${words} ${emoji}`;
}

/** The first word of an account name, or nothing when there is none. */
export function firstName(name?: string | null): string | null {
  const first = name?.trim().split(/\s+/)[0];
  return first ? first : null;
}

/** Today's date over the greeting: "Monday, 7 December". */
export function todayLabel(now: Date): string {
  return now.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
}
