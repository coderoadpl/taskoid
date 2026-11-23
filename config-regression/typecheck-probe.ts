import { join } from 'node:path';

import ts from 'typescript';

const root = process.cwd();
const written = process.argv.slice(2);
const configFile = ts.readConfigFile(join(root, 'tsconfig.json'), ts.sys.readFile);
if (configFile.error) throw new Error(ts.flattenDiagnosticMessageText(configFile.error.messageText, ' '));
const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, root);
if (parsed.errors.length) throw new Error(ts.formatDiagnosticsWithColorAndContext(parsed.errors, {
  getCurrentDirectory: () => root,
  getCanonicalFileName: (file) => file,
  getNewLine: () => '\n',
}));
const program = ts.createProgram({ rootNames: written, options: { ...parsed.options, noEmit: true } });
const sources = written.map((file) => {
  const source = program.getSourceFile(file);
  if (!source) throw new Error(`Compiler did not load ${file}`);
  return source;
});
const diagnostics = sources.flatMap((source) => [
  ...program.getSyntacticDiagnostics(source),
  ...program.getSemanticDiagnostics(source),
]).map((diagnostic) => ({
  code: diagnostic.code,
  file: diagnostic.file?.fileName ?? '(no file)',
  message: ts.flattenDiagnosticMessageText(diagnostic.messageText, ' '),
}));
process.stdout.write(JSON.stringify({ checkedFileCount: sources.length, diagnostics }));
