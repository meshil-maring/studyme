// Copies the app's code for showing a note as a page (mobile/src/lib) into src/share/app/, so the
// page a shared link opens (src/share/page.ts) reads exactly like the PDF the app makes, and the
// shared note's JSON is the StudyMe file format the app imports. The server never loads files from
// the app's folder: its Docker image has only this one.
//
// After changing one of these files in the app: npm run share:copy (test/share.test.ts fails until then).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const APP_FILES = ['note-html', 'math-html', 'rich-text', 'math-text', 'table', 'svg', 'ink', 'studyme-file', 'note-path'] as const;

const appPath = (name: string) => fileURLToPath(new URL(`../../mobile/src/lib/${name}.ts`, import.meta.url));
export const copyPath = (name: string) => fileURLToPath(new URL(`../src/share/app/${name}.ts`, import.meta.url));

export function readAppFile(name: string): string {
  return readFileSync(appPath(name), 'utf8');
}

/** The copy of an app file: its imports of the other copied files point at their copies. */
export function copyOf(name: string, source: string): string {
  const body = source.replace(/\r\n/g, '\n').replace(/from '@\/lib\/([a-z0-9-]+)'/g, (_, file: string) => {
    if (!(APP_FILES as readonly string[]).includes(file)) {
      throw new Error(`${name}.ts imports @/lib/${file}, which isn't copied: add it to APP_FILES.`);
    }
    return `from './${file}.ts'`;
  });
  if (/from '@\//.test(body)) throw new Error(`${name}.ts imports app code outside src/lib, which the server can't run.`);
  return (
    `// Copied from mobile/src/lib/${name}.ts by scripts/copy-app-files.ts. Don't change it here: change\n` +
    `// the app's file, then run npm run share:copy.\n${body}`
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  mkdirSync(fileURLToPath(new URL('../src/share/app/', import.meta.url)), { recursive: true });
  for (const name of APP_FILES) writeFileSync(copyPath(name), copyOf(name, readAppFile(name)));
  console.log(`Copied ${APP_FILES.length} files from mobile/src/lib into src/share/app.`);
}
