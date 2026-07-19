/**
 * Extracts an MCP tool registry from the omni-tools source using ts-morph.
 *
 * For every src/pages/tools/<category>/<tool>/service.ts in the omni-tools
 * checkout (OMNI_TOOLS_ROOT, default ../omni-tools):
 *   - the tool's entry functions are the named imports index.tsx makes from
 *     './service' (falling back to every exported function),
 *   - parameter types are mapped to zod schemas (primitives, literal unions,
 *     enums, arrays, plain options interfaces),
 *   - names/descriptions come from meta.ts i18n keys resolved against
 *     public/locales/en/<ns>.json.
 *
 * Output: src/generated/registry.ts (static imports so tsup can bundle the
 * services into dist) and src/generated/report.json (what was included or
 * skipped, and why).
 */
import { Project, Type, Node, FunctionDeclaration, VariableDeclaration, ParameterDeclaration, SyntaxKind } from 'ts-morph';
import * as fs from 'node:fs';
import * as path from 'node:path';

const OMNI_ROOT = path.resolve(process.env.OMNI_TOOLS_ROOT ?? path.join(import.meta.dirname, '..', '..', 'omni-tools'));
const TOOLS_DIR = path.join(OMNI_ROOT, 'src', 'pages', 'tools');
const LOCALES_DIR = path.join(OMNI_ROOT, 'public', 'locales', 'en');
const OUT_DIR = path.join(import.meta.dirname, '..', 'src', 'generated');

// Services that can't run in Node (browser/wasm APIs). Detected by source markers.
const BROWSER_MARKERS = /@ffmpeg|jimp|pdfjs-dist|pdf-lib|jspdf|heic|@imgly|browser-image-compression|tesseract|document\.|window\.|OffscreenCanvas|createObjectURL|FileReader|new Image\(|ghostscript/;

interface ToolEntry {
  name: string;
  title: string;
  description: string;
  category: string;
  importPath: string;
  importAlias: string;
  fnName: string;
  schemaProps: Record<string, string>; // prop -> zod expression source
  argOrder: string[]; // positional arg names in declaration order
}
interface SkipEntry { tool: string; fn?: string; reason: string }

const included: ToolEntry[] = [];
const skipped: SkipEntry[] = [];

const project = new Project({
  compilerOptions: {
    target: 99, module: 99, moduleResolution: 100, strict: false, skipLibCheck: true, allowJs: false,
    baseUrl: path.join(OMNI_ROOT, 'src'),
    paths: { '@tools/*': ['./tools/*'], '@utils/*': ['./utils/*'], '@assets/*': ['./assets/*'], '@components/*': ['./components/*'] }
  }
});

const locales: Record<string, any> = {};
function i18nLookup(key: string | undefined): string | undefined {
  // key like "csv:csvToJson.description"
  if (!key) return undefined;
  const m = key.match(/^([\w-]+):(.+)$/);
  if (!m) return undefined;
  const [, ns, dotted] = m;
  if (!(ns in locales)) {
    const f = path.join(LOCALES_DIR, `${ns}.json`);
    locales[ns] = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {};
  }
  return dotted.split('.').reduce((o: any, k: string) => (o ? o[k] : undefined), locales[ns]);
}

/** Map a TS type to a zod expression source string, or null if unsupported. */
function mapType(t: Type, depth = 0): string | null {
  if (depth > 3) return null;
  // Unwrap undefined/null out of unions; optionality is handled at the param level.
  if (t.isUnion()) {
    const parts = t.getUnionTypes().filter((u) => !u.isUndefined() && !u.isNull());
    if (parts.length === 0) return null;
    if (parts.length === 1) return mapType(parts[0], depth);
    if (parts.every((u) => u.isStringLiteral())) {
      const vals = parts.map((u) => JSON.stringify(u.getLiteralValue()));
      return `z.enum([${vals.join(', ')}])`;
    }
    if (parts.every((u) => u.isBooleanLiteral())) return 'z.boolean()';
    if (parts.every((u) => u.isNumberLiteral())) {
      const vals = parts.map((u) => `z.literal(${u.getLiteralValue()})`);
      return `z.union([${vals.join(', ')}])`;
    }
    const mapped = parts.map((u) => mapType(u, depth + 1));
    if (mapped.some((x) => x === null)) return null;
    return `z.union([${mapped.join(', ')}])`;
  }
  if (t.isStringLiteral()) return `z.literal(${JSON.stringify(t.getLiteralValue())})`;
  if (t.isNumberLiteral()) return `z.literal(${t.getLiteralValue()})`;
  if (t.isString()) return 'z.string()';
  if (t.isNumber()) return 'z.number()';
  if (t.isBoolean() || t.isBooleanLiteral()) return 'z.boolean()';
  if (t.isEnum()) {
    const decl = t.getSymbol()?.getDeclarations()?.[0];
    if (decl && Node.isEnumDeclaration(decl)) {
      const vals = decl.getMembers().map((mem) => mem.getValue()).filter((v) => typeof v === 'string');
      if (vals.length === decl.getMembers().length) return `z.enum([${vals.map((v) => JSON.stringify(v)).join(', ')}])`;
    }
    return null;
  }
  if (t.isArray()) {
    const inner = mapType(t.getArrayElementTypeOrThrow(), depth + 1);
    return inner ? `z.array(${inner})` : null;
  }
  if (t.isAny() || t.isUnknown()) return 'z.any()';
  const text = t.getText();
  if (text === 'File' || text === 'Blob' || text.includes('=>') || text.startsWith('Promise<')) return null;
  if (t.isObject() && !t.isTuple()) {
    const props = t.getProperties();
    if (props.length === 0 || props.length > 24) return null;
    const parts: string[] = [];
    for (const p of props) {
      const d = p.getDeclarations()[0];
      if (!d) return null;
      const pt = p.getTypeAtLocation(d);
      const inner = mapType(pt, depth + 1);
      if (!inner) return null;
      const opt = p.isOptional() || pt.isNullable() ? '.optional()' : '';
      parts.push(`${JSON.stringify(p.getName())}: ${inner}${opt}`);
    }
    return `z.object({ ${parts.join(', ')} })`;
  }
  return null;
}

function getExportedFunction(sf: import('ts-morph').SourceFile, name: string): { params: ParameterDeclaration[]; doc?: string } | null {
  const fn = sf.getFunction(name);
  if (fn && fn.isExported()) {
    return { params: fn.getParameters(), doc: fn.getJsDocs().map((j) => j.getDescription().trim()).join(' ') || undefined };
  }
  const v = sf.getVariableDeclaration(name);
  if (v && v.isExported()) {
    const init = v.getInitializer();
    if (init && (Node.isArrowFunction(init) || Node.isFunctionExpression(init))) {
      return { params: init.getParameters(), doc: undefined };
    }
  }
  return null;
}

function toSnake(s: string): string {
  return s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/-/g, '_').toLowerCase();
}

const categories = fs.readdirSync(TOOLS_DIR).filter((d) => fs.statSync(path.join(TOOLS_DIR, d)).isDirectory());
let aliasCounter = 0;

for (const category of categories.sort()) {
  const catDir = path.join(TOOLS_DIR, category);
  const tools = fs.readdirSync(catDir).filter((d) => fs.statSync(path.join(catDir, d)).isDirectory());
  for (const toolDir of tools.sort()) {
    const base = path.join(catDir, toolDir);
    const servicePath = path.join(base, 'service.ts');
    const toolId = `${category}/${toolDir}`;
    if (!fs.existsSync(servicePath)) { skipped.push({ tool: toolId, reason: 'no service.ts' }); continue; }
    const src = fs.readFileSync(servicePath, 'utf8');
    if (BROWSER_MARKERS.test(src)) { skipped.push({ tool: toolId, reason: 'browser/wasm-bound service' }); continue; }

    const sf = project.addSourceFileAtPath(servicePath);

    // Entry functions = named imports of './service' in index.tsx; fallback = all exports.
    let entryFns: string[] = [];
    const indexPath = path.join(base, 'index.tsx');
    if (fs.existsSync(indexPath)) {
      const idx = fs.readFileSync(indexPath, 'utf8');
      const m = idx.match(/import\s*\{([^}]+)\}\s*from\s*['"]\.\/service['"]/);
      if (m) entryFns = m[1].split(',').map((s) => s.trim().split(/\s+as\s+/)[0]).filter(Boolean);
    }
    if (entryFns.length === 0) {
      entryFns = [...sf.getFunctions().filter((f) => f.isExported()).map((f) => f.getName()!),
        ...sf.getVariableDeclarations().filter((v) => v.isExported() && v.getInitializerIfKind(SyntaxKind.ArrowFunction)).map((v) => v.getName())];
    }
    if (entryFns.length === 0) { skipped.push({ tool: toolId, reason: 'no entry functions found' }); continue; }

    // meta.ts i18n keys -> title/description
    let title = toolDir, description = '';
    const metaPath = path.join(base, 'meta.ts');
    if (fs.existsSync(metaPath)) {
      const meta = fs.readFileSync(metaPath, 'utf8');
      const nameKey = meta.match(/name:\s*['"]([^'"]+)['"]/)?.[1];
      const descKey = meta.match(/description:\s*['"]([^'"]+)['"]/)?.[1];
      title = i18nLookup(nameKey) ?? title;
      description = i18nLookup(descKey) ?? '';
    }

    const importAlias = `svc${aliasCounter++}`;
    const importPath = `@omni/pages/tools/${category}/${toolDir}/service`;
    let includedForTool = 0;

    // Resolve to actual functions first — index.tsx imports also carry types/consts
    // from './service', which must not count toward the multi-function suffix.
    const resolved = entryFns
      .map((fnName) => ({ fnName, fn: getExportedFunction(sf, fnName) }))
      .filter((r): r is { fnName: string; fn: NonNullable<ReturnType<typeof getExportedFunction>> } => r.fn !== null);
    if (resolved.length === 0) { skipped.push({ tool: toolId, reason: 'no entry exports resolve to functions' }); continue; }

    for (const { fnName, fn } of resolved) {
      const schemaProps: Record<string, string> = {};
      const argOrder: string[] = [];
      let ok = true;
      for (const p of fn!.params) {
        const pName = p.getName();
        if (!/^[A-Za-z_$][\w$]*$/.test(pName)) { skipped.push({ tool: toolId, fn: fnName, reason: `unsupported param pattern '${pName}'` }); ok = false; break; }
        const zod = mapType(p.getType());
        if (!zod) { skipped.push({ tool: toolId, fn: fnName, reason: `unmappable type for '${pName}': ${p.getType().getText().slice(0, 80)}` }); ok = false; break; }
        const hasDefault = p.hasInitializer();
        const optional = p.isOptional() || hasDefault;
        const desc = hasDefault ? `.describe(${JSON.stringify('default: ' + p.getInitializer()!.getText().slice(0, 40))})` : '';
        schemaProps[pName] = `${zod}${desc}${optional ? '.optional()' : ''}`;
        argOrder.push(pName);
      }
      if (!ok) continue;

      const suffix = resolved.length > 1 ? `_${toSnake(fnName)}` : '';
      let name = `${toSnake(category)}_${toSnake(toolDir)}${suffix}`.replace(/__+/g, '_').slice(0, 64);
      const fnDoc = fn!.doc ? ` ${fn!.doc}` : '';
      included.push({
        name, title: resolved.length > 1 ? `${title} (${fnName})` : title,
        description: `${description}${fnDoc}`.trim() || title,
        category, importPath, importAlias, fnName, schemaProps, argOrder
      });
      includedForTool++;
    }
    if (includedForTool === 0 && !skipped.some((s) => s.tool === toolId)) {
      skipped.push({ tool: toolId, reason: 'no functions passed extraction' });
    }
  }
}

// Dedupe tool names (paranoia; keeps registry valid)
const seen = new Map<string, number>();
for (const e of included) {
  const n = seen.get(e.name) ?? 0;
  seen.set(e.name, n + 1);
  if (n > 0) e.name = `${e.name}_${n + 1}`.slice(0, 64);
}

// Emit registry
const importsBlock = [...new Map(included.map((e) => [e.importAlias, e])).values()]
  .map((e) => `import * as ${e.importAlias} from '${e.importPath}';`).join('\n');
const entriesBlock = included.map((e) => `  {
    name: ${JSON.stringify(e.name)},
    title: ${JSON.stringify(e.title)},
    description: ${JSON.stringify(e.description)},
    category: ${JSON.stringify(e.category)},
    schema: { ${Object.entries(e.schemaProps).map(([k, v]) => `${JSON.stringify(k)}: ${v}`).join(', ')} },
    invoke: async (a: Record<string, any>) => (${e.importAlias} as any).${e.fnName}(${e.argOrder.map((n) => `a[${JSON.stringify(n)}]`).join(', ')})
  }`).join(',\n');

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, 'registry.ts'), `// AUTO-GENERATED by scripts/generate.ts — do not edit.
// Extracted from omni-tools (${included.length} tools included, ${skipped.length} skip records).
import { z } from 'zod';
${importsBlock}

export interface RegisteredTool {
  name: string;
  title: string;
  description: string;
  category: string;
  schema: Record<string, z.ZodTypeAny>;
  invoke: (args: Record<string, any>) => Promise<unknown>;
}

export const tools: RegisteredTool[] = [
${entriesBlock}
];
`);
// Shim for omni-tools' src/i18n (which imports react-i18next): the only VALUE
// it exports that services use is validNamespaces = the locale namespace list,
// which is exactly the set of en locale JSON files. Derive it from upstream.
const namespaces = fs.readdirSync(LOCALES_DIR).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, ''));
fs.writeFileSync(path.join(OUT_DIR, 'i18n-shim.ts'), `// AUTO-GENERATED — stands in for omni-tools src/i18n without dragging in React.
export const validNamespaces = ${JSON.stringify(namespaces)} as const;
export type I18nNamespaces = (typeof validNamespaces)[number];
export type FullI18nKey = string;
export default {};
`);

fs.writeFileSync(path.join(OUT_DIR, 'report.json'), JSON.stringify({
  generatedAt: 'omni-tools-mcp generate',
  omniRoot: OMNI_ROOT,
  includedCount: included.length,
  skipped,
  included: included.map((e) => ({ name: e.name, tool: `${e.category}`, fn: e.fnName, params: e.argOrder }))
}, null, 2));

console.log(`included: ${included.length} tools`);
console.log(`skipped:  ${skipped.length} records`);
const byReason: Record<string, number> = {};
for (const s of skipped) byReason[s.reason.split(':')[0]] = (byReason[s.reason.split(':')[0]] ?? 0) + 1;
console.table(byReason);
