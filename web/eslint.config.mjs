import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

// Own flat config, so the repo's lint gate never falls back to a parent config.
export default defineConfig([
  ...nextVitals,
  ...nextTs,
  // The effects here start fetches whose results land in state after an await; the rule can't
  // tell that apart from a synchronous setState, so it is off rather than silenced line by line.
  { rules: { 'react-hooks/set-state-in-effect': 'off' } },
  globalIgnores(['.next/**', 'next-env.d.ts']),
]);
