import { defineConfig } from 'tsup';
import path from 'node:path';

// Root of the omni-tools checkout we extract from. Sibling clone by default;
// override with OMNI_TOOLS_ROOT (also used by scripts/generate.ts).
const OMNI_ROOT = path.resolve(
  process.env.OMNI_TOOLS_ROOT ?? path.join(__dirname, '..', 'omni-tools')
);

export default defineConfig({
  entry: { index: 'src/index.ts', http: 'src/http.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node20',
  clean: true,
  // Bundle the omni-tools services into dist so the runtime image needs no checkout.
  noExternal: [/.*/],
  external: [],
  esbuildPlugins: [
    {
      name: 'omni-shims',
      setup(build) {
        const stub = path.join(__dirname, 'src', 'stub.cjs');
        const i18nShim = path.join(__dirname, 'src', 'generated', 'i18n-shim.ts');
        // React-world modules reached only via type-only/UI-helper imports → empty stub.
        // Crucially includes @tools/*: utils/string.ts imports the central tool
        // registry (getToolsByCategory), which would drag every meta.ts and its
        // lazy(() => import('./index')) — i.e. the whole React app — into the bundle.
        build.onResolve(
          { filter: /^(react|react-dom|react-i18next|i18next-http-backend|i18next-browser-languagedetector)$|^@components\/|^@tools(\/|$)/ },
          () => ({ path: stub })
        );
        // omni-tools' src/i18n pulls react-i18next; swap in the generated shim.
        build.onResolve({ filter: /^\.\.?\/.*i18n$/ }, (args) => {
          const resolved = path.resolve(args.resolveDir, args.path);
          if (resolved === path.join(OMNI_ROOT, 'src', 'i18n')) return { path: i18nShim };
          return undefined;
        });
      }
    }
  ],
  esbuildOptions(options) {
    // omni-tools sources import npm packages relative to THEIR tree, which has
    // no node_modules — resolve everything against ours instead.
    options.nodePaths = [path.join(__dirname, 'node_modules')];
    // NOTE: no '@tools' alias — esbuild aliases resolve BEFORE plugins, and the
    // omni-shims plugin must intercept @tools/* to stub out the UI registry.
    options.alias = {
      '@omni': path.join(OMNI_ROOT, 'src'),
      '@utils': path.join(OMNI_ROOT, 'src', 'utils'),
      // omni-tools also uses Vite baseUrl-style bare imports
      'utils': path.join(OMNI_ROOT, 'src', 'utils'),
      'pages': path.join(OMNI_ROOT, 'src', 'pages')
    };
  }
});
