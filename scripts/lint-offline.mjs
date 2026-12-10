// Runs Forge's client-side linters (the same @forge/lint package `forge lint` uses) without a
// Forge login. `forge lint` adds server-side checks once you are logged in; run that too.
import { createRequire } from 'module';
import { readdirSync, statSync, readFileSync } from 'fs';
import path from 'path';
import { parse } from 'yaml';

const require = createRequire(import.meta.url);
const lintPath = require.resolve('@forge/lint', { paths: [path.resolve('node_modules/@forge/cli')] });
const { lint, reportLintResults, problemCount } = await import(lintPath);

const walk = (dir) =>
  readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });

const manifest = parse(readFileSync('manifest.yml', 'utf8'));
const files = walk('src').filter((f) => /\.(js|jsx|ts|tsx)$/.test(f));
const logger = { info: console.log, warn: console.warn, error: console.error, debug: () => {}, trace: () => {} };
const statsig = { getDeprecatedRuntimes: async () => [] };

// 1. Full manifest validation (schema, modules, handlers, resources), as forge deploy does.
const manifestLib = await import(require.resolve('@forge/manifest', { paths: [path.resolve('node_modules/@forge/cli')] }));
const validation = await manifestLib.validate(false, path.resolve('manifest.yml'));
if (!validation.success) {
  for (const e of validation.errors ?? []) console.error(`manifest.yml${e.line ? `:${e.line}` : ''}  error  ${e.message}`);
  console.error(`manifest validation: ${(validation.errors ?? []).length} error(s)`);
  process.exit(1);
}
console.log('manifest validation: ok');

// 2. Client-side source linters.
const results = await lint(files, manifest, 'development', logger, statsig, { linter: { mode: 'client-side' } });
reportLintResults(logger, results);
const { errors, warnings } = problemCount(results);
console.log(`forge client-side lint: ${errors} error(s), ${warnings} warning(s)`);
process.exit(errors > 0 ? 1 : 0);
