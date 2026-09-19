// Fast single-file syntax check (transpile only, no type resolution).
// Used to verify a surgical edit compiles without paying for a full `tsc`.
import ts from 'typescript';
import { readFileSync } from 'node:fs';

const files = process.argv.slice(2);
let failed = false;

for (const file of files) {
  const source = readFileSync(file, 'utf8');
  const result = ts.transpileModule(source, {
    fileName: file,
    reportDiagnostics: true,
    compilerOptions: {
      jsx: ts.JsxEmit.ReactJSX,
      target: ts.ScriptTarget.ES2020,
      module: ts.ModuleKind.ESNext,
    },
  });
  const errors = (result.diagnostics ?? []).filter(
    (d) => d.category === ts.DiagnosticCategory.Error,
  );
  if (errors.length === 0) {
    console.log(`OK      ${file}`);
    continue;
  }
  failed = true;
  console.log(`FAILED  ${file}`);
  for (const d of errors) {
    const msg = ts.flattenDiagnosticMessageText(d.messageText, '\n');
    if (d.file && d.start !== undefined) {
      const { line, character } = d.file.getLineAndCharacterOfPosition(d.start);
      console.log(`  ${line + 1}:${character + 1}  ${msg}`);
    } else {
      console.log(`  ${msg}`);
    }
  }
}

process.exit(failed ? 1 : 0);