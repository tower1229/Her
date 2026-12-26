const { transformSync } = require('esbuild');

// Type checking stays in tsc. Jest only needs CommonJS and the original source locations.
module.exports = {
  process(source, filename) {
    return transformSync(source, {
      loader: 'ts',
      format: 'cjs',
      target: 'node24',
      sourcefile: filename,
      sourcemap: 'inline',
    });
  },
};
