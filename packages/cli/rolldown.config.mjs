// One self-contained file: @envx/core is private to this repo, so npm could not install it.
export default {
  input: 'src/index.ts',
  platform: 'node',
  output: { dir: 'dist', entryFileNames: 'index.js', format: 'esm', cleanDir: true },
};
