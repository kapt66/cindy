import { describe, expect, it } from 'vitest';
import { decodeP4Output, parseP4Output } from '../p4OutputParser';

describe('parseP4Output', () => {
  it('parses JSON lines and preserves diagnostic fields as strings', () => {
    expect(parseP4Output('\uFEFF{"clientName":"demo","caseHandling":"insensitive"}\r\n'
      + '{"severity":2,"generic":17,"fmt0":"File(s) not opened on this client."}')).toEqual([
      { clientName: 'demo', caseHandling: 'insensitive' },
      { severity: '2', generic: '17', fmt0: 'File(s) not opened on this client.' },
    ]);
  });

  it('separates tagged records and preserves multiline fields and empty values', () => {
    expect(parseP4Output([
      '... change 123', '... desc First line', '  Second line', '', 'Third line', '... status pending', '',
      '... change 124', '... desc ', '... change 125', '... desc Fourth line', '',
    ].join('\r\n'))).toEqual([
      { change: '123', desc: 'First line\n  Second line\n\nThird line', status: 'pending' },
      { change: '124', desc: '' },
      { change: '125', desc: 'Fourth line' },
    ]);
    expect(parseP4Output('... __proto__ untrusted\n... clientName p4')).toEqual([
      { ['__proto__']: 'untrusted', clientName: 'p4' },
    ]);
  });

  it('keeps the status and shelved files with the describe -S -s description', () => {
    expect(parseP4Output([
      '... change 123', '... user alice', '... client workspace', '... desc Shelved changes', '',
      '... status pending', '... depotFile0 //depot/main/file.txt', '... action0 edit', '',
    ].join('\n'), 'tagged')).toEqual([
      { change: '123', user: 'alice', client: 'workspace', desc: 'Shelved changes\n',
        status: 'pending', depotFile0: '//depot/main/file.txt', action0: 'edit' },
    ]);
  });

  it('parses consecutive describe records with multiline descriptions', () => {
    expect(parseP4Output([
      '... change 123', '... desc First line', 'Second line', '', '... status submitted',
      '... depotFile0 //depot/main/file.txt', '',
      '... change 124', '... desc Next change', '', '', '... status pending',
      '... depotFile0 //depot/main/other.txt', '',
    ].join('\r\n'))).toEqual([
      { change: '123', desc: 'First line\nSecond line\n', status: 'submitted', depotFile0: '//depot/main/file.txt' },
      { change: '124', desc: 'Next change\n\n', status: 'pending', depotFile0: '//depot/main/other.txt' },
    ]);
  });

  it('keeps clients separate when a trailing Description is followed by a repeated client key', () => {
    expect(parseP4Output([
      '... client first', '... Owner alice', '... Description First workspace', '',
      '... client second', '... Owner bob', '... Description Second workspace', '', '... Root /work/second', '',
    ].join('\n'))).toEqual([
      { client: 'first', Owner: 'alice', Description: 'First workspace' },
      { client: 'second', Owner: 'bob', Description: 'Second workspace\n', Root: '/work/second' },
    ]);
  });

  it('keeps diagnostic blocks and blank lines after ordinary fields as record boundaries', () => {
    expect(parseP4Output([
      '... change 123', '... desc Shelved change', '', '... code error', '... data Access denied.', '',
      '... client workspace', '', '... status pending',
    ].join('\n'), 'tagged')).toEqual([
      { change: '123', desc: 'Shelved change' },
      { code: 'error', data: 'Access denied.', severity: '3' },
      { client: 'workspace' },
      { status: 'pending' },
    ]);
  });

  it('preserves tagged diagnostics and classifies raw error lines', () => {
    expect(parseP4Output([
      '... code error', '... severity 2', '... generic 17', '... fmt0 No files to reconcile.', '',
      '... code error', '... data Connect failed.', '',
      'error: Access denied.', '  Run p4 login.', '',
      'error: Server unavailable.',
    ].join('\n'), 'tagged')).toEqual([
      { code: 'error', severity: '2', generic: '17', fmt0: 'No files to reconcile.' },
      { code: 'error', severity: '3', data: 'Connect failed.' },
      { code: 'error', severity: '3', data: 'Access denied.\n  Run p4 login.' },
      { code: 'error', severity: '3', data: 'Server unavailable.' },
    ]);
  });

  it('distinguishes empty results from malformed responses', () => {
    expect(parseP4Output(' \r\n\t')).toEqual([]);
    expect(parseP4Output(Buffer.alloc(0), 'tagged')).toEqual([]);
    expect(() => parseP4Output('{"field":1}\n{invalid}')).toThrow('Invalid P4 JSON output');
    expect(() => parseP4Output('null', 'json')).toThrow('Invalid P4 JSON output');
    expect(() => parseP4Output('unexpected plain output')).toThrow('Invalid P4 tagged output');
  });

  it('decodes UTF-8 and GB18030 without silently replacing invalid bytes', () => {
    expect(parseP4Output(Buffer.from('... desc \u4e2d\u6587'))).toEqual([{ desc: '\u4e2d\u6587' }]);
    const bytes = Buffer.concat([Buffer.from('... desc '), Buffer.from([0xd6, 0xd0, 0xce, 0xc4])]);
    expect(parseP4Output(bytes)).toEqual([{ desc: '\u4e2d\u6587' }]);
    expect(() => decodeP4Output(Buffer.from([0x81]))).toThrow('Invalid P4 output encoding');
  });
});
