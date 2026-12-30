import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['dist/', '.verify/', 'screenshots/'] },
  js.configs.recommended,
  {
    files: ['src/**/*.js'],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.worker,
        GPUBufferUsage: 'readonly',
        GPUShaderStage: 'readonly',
        GPUMapMode: 'readonly',
      },
    },
  },
  { files: ['tools/**', 'tests/**', '*.config.js'], languageOptions: { globals: globals.node } },
];
