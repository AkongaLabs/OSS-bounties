import { test } from 'bun:test';
import { execFileSync } from 'node:child_process';
for (const file of ['ui.cjs','background.cjs']) {
  test(file, () => {
    execFileSync('node',[file],{cwd:import.meta.dir,stdio:'inherit'});
  },120000);
}
