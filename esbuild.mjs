import { build } from 'esbuild';

const shared = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  external: ['vscode'],
  // Prefer ES modules: the UMD build of jsonc-parser does not bundle.
  mainFields: ['module', 'main'],
  logLevel: 'info',
};

await build({ ...shared, entryPoints: ['src/extension.ts'], outfile: 'dist/extension.cjs' });
if (process.argv.includes('--tests')) {
  await build({ ...shared, entryPoints: ['test/integration/suite.ts'], outfile: 'dist/test/suite.cjs' });
}
