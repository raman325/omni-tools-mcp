// Smoke test: spawn dist/index.js over stdio, list tools, call a sample set.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const client = new Client({ name: 'smoke', version: '0.0.0' });
await client.connect(new StdioClientTransport({ command: 'node', args: ['dist/index.js'] }));

const { tools } = await client.listTools();
console.log(`tools listed: ${tools.length}`);

const calls = [
  ['string_join', { text: 'a \nb\n\nc ', joinCharacter: '-' }],
  ['json_prettify', { text: '{"b":1,"a":[2,3]}', options: { indentationType: 'space', spacesCount: 2 } }],
  ['csv_csv_to_json', { csv: 'name,age\nalice,30\nbob,25' }],
  ['list_sort', { sortingMethod: 'alphabetic', splitOperatorType: 'symbol', input: 'b\na\nc', increasing: true, splitSeparator: '\n', joinSeparator: '\n', removeDuplicated: false, caseSensitive: false }],
  ['time_crontab_guru', { input: '*/5 * * * *' }],
  ['number_arithmetic_sequence', { firstTerm: 2, commonDifference: 3, numberOfTerms: 5, separator: ', ' }],
  ['string_reverse', { input: 'hello', multiLine: false, emptyItems: false, trim: false }],
  ['time_convert_days_to_hours', { input: '2', hoursFlag: false }]
];

let pass = 0, fail = 0;
for (const [name, args] of calls) {
  const t = tools.find((x) => x.name === name || x.name.startsWith(name));
  if (!t) { console.log(`✗ ${name}: NOT FOUND`); fail++; continue; }
  try {
    const res = await client.callTool({ name: t.name, arguments: args });
    const text = res.content?.[0]?.text ?? '';
    const status = res.isError ? '✗ ERROR' : '✓';
    if (res.isError) fail++; else pass++;
    console.log(`${status} ${t.name}: ${JSON.stringify(text).slice(0, 100)}`);
  } catch (e) {
    console.log(`✗ ${t.name}: threw ${e.message?.slice(0, 120)}`);
    fail++;
  }
}
console.log(`\npass: ${pass}, fail: ${fail}`);
await client.close();
process.exit(fail ? 1 : 0);
