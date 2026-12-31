import { DiffEditor, Editor, useMonaco } from '@monaco-editor/react';
import { useEffect, useRef } from 'react';
import type { editor } from 'monaco-editor';
import { useTheme } from '../../hooks/useTheme';
import type { Diagnostic, StudioValidation } from './studio-api';

function language(path: string) {
  const suffix = path.split(' · ')[0].split('.').at(-1) ?? '';
  return ({ py: 'python', c: 'c', h: 'c', cpp: 'cpp', hpp: 'cpp', md: 'markdown', json: 'json' })[suffix] ?? 'plaintext';
}
const options = { automaticLayout: true, minimap: { enabled: false }, scrollBeyondLastLine: false, tabSize: 4, fontSize: 13 };

export function StudioEditor({ id, path, value, original, change, diagnostics, methods, location, plain }: {
  id: string; path: string; value: string; original?: string; change?: (value: string) => void;
  diagnostics: Diagnostic[]; methods: StudioValidation['methods']; location?: { path: string; line: number }; plain: boolean;
}) {
  const { theme } = useTheme();
  const monaco = useMonaco();
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const textArea = useRef<HTMLTextAreaElement>(null);
  const lastJump = useRef<typeof location>();
  const editorTheme = theme === 'dark' ? 'vs-dark' : 'light';

  useEffect(() => {
    if (!monaco || !change || !methods.length) return;
    const provider = monaco.languages.registerCompletionItemProvider('python', {
      provideCompletionItems(model, position) {
        if (model !== editorRef.current?.getModel()) return { suggestions: [] };
        const range = model.getWordUntilPosition(position);
        return { suggestions: methods.map(({ name, signature }) => ({ label: name, kind: monaco.languages.CompletionItemKind.Function,
          documentation: `Researcher SDK v1 · ${signature}`, insertText: `def ${signature}:\n\t\${1:raise NotImplementedError()}`,
          insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
          range: { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, ...range },
        })) };
      },
    });
    return () => provider.dispose();
  }, [monaco, methods, change]);

  function sync(instance: editor.IStandaloneCodeEditor | null) {
    const model = instance?.getModel();
    if (model && monaco) monaco.editor.setModelMarkers(model, 'research-sdk', diagnostics.filter(item => item.path === path && item.line)
      .map(item => {
        const line = Math.min(item.line!, value.split('\n').length);
        return { severity: monaco.MarkerSeverity.Error, message: item.message, startLineNumber: line, endLineNumber: line,
          startColumn: 1, endColumn: model.getLineMaxColumn(line) };
      }));
    if (location?.path === path && location !== lastJump.current && (plain ? textArea.current : instance)) {
      lastJump.current = location;
      instance?.revealLineInCenter(location.line);
      instance?.setPosition({ lineNumber: location.line, column: 1 });
      instance?.focus();
      if (textArea.current) {
        const offset = value.split('\n').slice(0, location.line - 1).reduce((sum, line) => sum + line.length + 1, 0);
        textArea.current.focus(); textArea.current.setSelectionRange(offset, offset);
      }
    }
  }
  useEffect(() => { sync(editorRef.current); });

  if (original !== undefined && !plain) return <DiffEditor height="100%" language={language(path)} theme={editorTheme}
    original={original} modified={value} options={{ ...options, readOnly: true, renderSideBySide: true }} loading="Loading source diff…"/>;
  if (plain) return <div className={original === undefined ? 'crypto-studio-plain' : 'crypto-studio-plain is-diff'}>
    {original !== undefined && <textarea aria-label="Previous version" readOnly value={original}/>}
    <textarea aria-label={path} ref={textArea} spellCheck={false} readOnly={!change || original !== undefined} value={value} onChange={event => change?.(event.target.value)}/>
  </div>;
  return <Editor height="100%" path={`studio/${id}/${path}`} language={language(path)} theme={editorTheme} value={value}
    loading="Loading editor…" options={{ ...options, readOnly: !change, ariaLabel: path }}
    onChange={text => change?.(text ?? '')} onMount={instance => { editorRef.current = instance; sync(instance); }}/>;
}
