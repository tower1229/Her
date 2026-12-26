const path = require('node:path');

/** @type {import('jest').Config} */
module.exports = {
  transform: {
    '^.+\\.ts$': '<rootDir>/scripts/jest-transform.cjs',
  },
  testEnvironment: 'node',
  testMatch: ['**/src/**/*.test.ts'],
  watchman: false,
  cacheDirectory: path.join(__dirname, '.jest-cache'),
};
