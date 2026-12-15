import { cpSync } from 'node:fs';

// The page's files ship next to the compiled code: dist/assets.
cpSync('assets', 'dist/assets', { recursive: true });
