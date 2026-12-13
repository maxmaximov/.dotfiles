// test/usage.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeSessionUsage, extractShellCommands, formatHeaderSummary, formatSidebarSections } from '../lib/usage.mjs';

const MCP_SERVERS = [
  { name: 'figma', status: { status: 'disabled' } },
  { name: 'chrome', status: { status: 'disabled' } },
  { name: 'chrome-devtools', status: { status: 'connected' } },
  { name: 'youtrack', status: { status: 'disabled' } },
];

const toolPart = (name, state) => ({ type: 'tool', id: `call_${name}`, name, state, time: { created: 1 } });
const assistantMsg = (...parts) => ({ id: 'msg_a', type: 'assistant', time: { created: 1 }, content: parts });

test('analyzeSessionUsage handles empty or missing messages', () => {
  for (const input of [undefined, []]) {
    const res = analyzeSessionUsage(input, { mcpServers: MCP_SERVERS });
    assert.equal(res.isEmpty, true);
    assert.equal(res.totalMisses, 0);
    assert.equal(res.skills.totalCalls, 0);
    assert.equal(res.mcp.totalCalls, 0);
    assert.equal(res.codeMode.totalCalls, 0);
    assert.equal(res.subagents.totalCalls, 0);
    assert.equal(res.tools.totalCalls, 0);
  }
});

test('analyzeSessionUsage counts skills from tool calls and manual activations without double-counting', () => {
  const messages = [
    { id: 'u1', type: 'user', time: { created: 1 }, text: '/brainstorming', skills: [{ id: 'brainstorming', name: 'brainstorming' }] },
    { id: 's1', type: 'skill', time: { created: 2 }, skill: 'brainstorming', name: 'brainstorming', text: '...' },
    { id: 's2', type: 'skill', time: { created: 3 }, skill: 'glean-cli', name: 'glean-cli', text: '...' },
    assistantMsg(
      toolPart('skill', { status: 'completed', input: { id: 'opencode' }, metadata: { name: 'OpenCode' }, content: [] }),
      toolPart('skill', { status: 'completed', input: { id: 'opencode' }, metadata: { name: 'OpenCode' }, content: [] }),
    ),
  ];

  const res = analyzeSessionUsage(messages, { mcpServers: MCP_SERVERS });
  assert.equal(res.isEmpty, false);
  assert.equal(res.tools.totalCalls, 0);
  assert.equal(res.skills.totalCalls, 4);
  assert.deepEqual(res.skills.items, [
    { name: 'opencode', calls: 2, errors: 0 },
    { name: 'brainstorming', calls: 1, errors: 0 },
    { name: 'glean-cli', calls: 1, errors: 0 },
  ]);
});

test('analyzeSessionUsage deduplicates manual skill activation even in reverse-chronological order', () => {
  const messages = [
    { id: 's1', type: 'skill', time: { created: 2 }, skill: 'brainstorming', name: 'brainstorming', text: '...' },
    { id: 'u1', type: 'user', time: { created: 1 }, text: '/brainstorming', skills: [{ id: 'brainstorming', name: 'brainstorming' }] },
  ];

  const res = analyzeSessionUsage(messages, { mcpServers: MCP_SERVERS });
  assert.equal(res.skills.totalCalls, 1);
  assert.deepEqual(res.skills.items, [{ name: 'brainstorming', calls: 1, errors: 0 }]);
});

test('analyzeSessionUsage routes direct and Code Mode MCP calls to mcp using longest server match', () => {
  const messages = [
    assistantMsg(
      toolPart('chrome-devtools_fill', { status: 'completed', input: {}, metadata: {}, content: [] }),
      toolPart('figma_get_screenshot', { status: 'completed', input: {}, metadata: {}, content: [] }),
      toolPart('execute', {
        status: 'completed',
        input: { code: 'await tools.figma.get_screenshot(); await tools["chrome-devtools"].click(); await tools.chrome_devtools.click();' },
        metadata: {
          toolCalls: [
            { tool: 'figma.get_screenshot', status: 'completed', input: {} },
            { tool: 'chrome-devtools.click', status: 'completed', input: {} },
            { tool: 'chrome_devtools.click', status: 'completed', input: {} },
          ],
        },
        content: [],
      }),
    ),
  ];

  const res = analyzeSessionUsage(messages, { mcpServers: MCP_SERVERS });
  assert.equal(res.tools.totalCalls, 0);
  assert.equal(res.codeMode.totalCalls, 0);
  assert.equal(res.mcp.totalCalls, 5);
  assert.deepEqual(res.mcp.items, [
    { name: 'chrome-devtools · click', server: 'chrome-devtools', calls: 2, errors: 0 },
    { name: 'figma · get_screenshot', server: 'figma', calls: 2, errors: 0 },
    { name: 'chrome-devtools · fill', server: 'chrome-devtools', calls: 1, errors: 0 },
  ]);
});

test('analyzeSessionUsage routes non-MCP execute calls to codeMode without double-counting', () => {
  const messages = [
    assistantMsg(
      toolPart('execute', {
        status: 'completed',
        input: { code: 'return await tools.automation.create({})' },
        metadata: {
          toolCalls: [
            { tool: 'automation.create', status: 'completed', input: {} },
            { tool: 'automation.create', status: 'error', input: {} },
          ],
        },
        content: [],
      }),
      toolPart('execute', {
        status: 'completed',
        input: { code: 'return search("worktree")' },
        metadata: { toolCalls: [] },
        content: [],
      }),
    ),
  ];

  const res = analyzeSessionUsage(messages, { mcpServers: MCP_SERVERS });
  assert.equal(res.tools.totalCalls, 0);
  assert.equal(res.mcp.totalCalls, 0);
  assert.equal(res.codeMode.totalCalls, 3);
  assert.deepEqual(res.codeMode.items, [
    { name: 'automation.create', calls: 2, errors: 1 },
    { name: 'execute', calls: 1, errors: 0 },
  ]);
});

test('analyzeSessionUsage routes subagent calls by agent name and excludes them from tools', () => {
  const messages = [
    assistantMsg(
      toolPart('subagent', { status: 'completed', input: { agent: 'explore' }, metadata: {}, content: [] }),
      toolPart('subagent', { status: 'completed', input: { agent: 'explore' }, metadata: {}, content: [] }),
      toolPart('subagent', { status: 'completed', input: { agent: 'general' }, metadata: {}, content: [] }),
    ),
  ];

  const res = analyzeSessionUsage(messages, { mcpServers: MCP_SERVERS });
  assert.equal(res.tools.totalCalls, 0);
  assert.equal(res.subagents.totalCalls, 3);
  assert.deepEqual(res.subagents.items, [
    { name: 'explore', calls: 2, errors: 0 },
    { name: 'general', calls: 1, errors: 0 },
  ]);
});

test('analyzeSessionUsage aggregates regular tools and counts non-miss errors inline', () => {
  const messages = [
    assistantMsg(
      toolPart('read', { status: 'completed', input: { path: 'a.ts' }, metadata: {}, content: [] }),
      toolPart('read', { status: 'error', input: { path: 'b.ts' }, error: { type: 'tool.execution', message: 'File not found: b.ts' } }),
      toolPart('edit', { status: 'error', input: {}, error: { type: 'tool.execution', message: 'Could not find oldString in a.ts' } }),
      toolPart('webfetch', { status: 'error', input: {}, error: { type: 'unknown', message: 'StatusCode: non 2xx status code (403 GET https://example.com)' } }),
      toolPart('glob', { status: 'completed', input: { pattern: '*' }, metadata: {}, content: [] }),
    ),
  ];

  const res = analyzeSessionUsage(messages, { mcpServers: MCP_SERVERS });
  assert.equal(res.totalMisses, 0);
  assert.equal(res.tools.totalCalls, 5);
  assert.deepEqual(res.tools.items, [
    { name: 'read', calls: 2, errors: 1 },
    { name: 'edit', calls: 1, errors: 1 },
    { name: 'glob', calls: 1, errors: 0 },
    { name: 'webfetch', calls: 1, errors: 1 },
  ]);
});

test('analyzeSessionUsage detects skill, subagent, tool, MCP, and Code Mode misses', () => {
  const messages = [
    assistantMsg(
      toolPart('skill', { status: 'error', input: { id: 'missing-skill' }, error: { type: 'tool.execution', message: 'Skill not found: missing-skill' } }),
      toolPart('skill', { status: 'error', input: { id: 'secret-skill' }, error: { type: 'permission', message: 'Permission denied for skill secret-skill' } }),
      toolPart('subagent', { status: 'error', input: { agent: 'ci' }, error: { type: 'permission', message: 'Denied by permission rule' } }),
      toolPart('ghost_tool', { status: 'error', input: {}, error: { type: 'tool.execution', message: 'Unknown tool: ghost_tool' } }),
      toolPart('execute', {
        status: 'error',
        input: { code: 'return await tools.figma.get_screenshot({})' },
        error: { type: 'tool.execution', message: "TypeError: Cannot read properties of undefined (reading 'get_screenshot')" },
      }),
      toolPart('execute', {
        status: 'error',
        input: { code: 'return await tools.jira.listIssues()' },
        error: { type: 'tool.execution', message: "TypeError: Cannot read properties of undefined (reading 'listIssues')" },
      }),
    ),
  ];

  const res = analyzeSessionUsage(messages, { mcpServers: MCP_SERVERS });
  assert.equal(res.totalMisses, 6);
  assert.deepEqual(res.skills.misses, [
    { name: 'missing-skill', reason: 'not found', count: 1 },
    { name: 'secret-skill', reason: 'denied', count: 1 },
  ]);
  assert.deepEqual(res.subagents.misses, [
    { name: 'ci', reason: 'denied', count: 1 },
  ]);
  assert.deepEqual(res.tools.misses, [
    { name: 'ghost_tool', reason: 'not found', count: 1 },
  ]);
  assert.deepEqual(res.mcp.misses, [
    { name: 'figma', server: 'figma', reason: 'disabled', count: 1 },
  ]);
  assert.deepEqual(res.codeMode.misses, [
    { name: 'jira', reason: 'not found', count: 1 },
  ]);
});

test('extractShellCommands parses chains, pipes, env prefixes, wrappers, and ignores quoted separators', () => {
  assert.deepEqual(extractShellCommands('git add a && git commit -m "x | y; z" && git push'), ['git', 'git', 'git']);
  assert.deepEqual(extractShellCommands('FOO=1 env -u BAR /usr/bin/python3 -c "import a; print(1)" | grep 1 || true'), [
    'python3',
    'grep',
  ]);
  assert.deepEqual(extractShellCommands('# comment\nopencode api get /api/mcp | head -n 5'), ['opencode', 'head']);
});

test('extractShellCommands skips heredoc bodies, loop headers, and non-command fragments', () => {
  const pyHeredoc = [
    "python3 - <<'PY'",
    'import pathlib',
    'src = "<div style=\\"color:var(--ring-link); align-items:center\\">1. Desktop</div>"',
    'assert len(src) > 0',
    'PY',
    'cp a b',
  ].join('\n');
  assert.deepEqual(extractShellCommands(pyHeredoc), ['python3', 'cp']);

  const tabbedHeredoc = "cat <<-'EOF' > out.html\n\tcolor:var(--ring-link)\n\tEOF\nls -la";
  assert.deepEqual(extractShellCommands(tabbedHeredoc), ['cat', 'ls']);

  const partialHeredoc = "cat <<'HTML'\n<div>streaming body\ncolor:var(--ring-link)";
  assert.deepEqual(extractShellCommands(partialHeredoc), ['cat']);

  assert.deepEqual(extractShellCommands('for f in a b; do rm "$f"; done'), ['rm']);
  assert.deepEqual(extractShellCommands('cat <<< "hello; world" | jq .'), ['cat', 'jq']);
});

test('analyzeSessionUsage routes shell commands and cmd-not-found misses into shell bucket', () => {
  const messages = [
    assistantMsg(
      toolPart('shell', {
        status: 'completed',
        input: { command: 'yt issue list' },
        metadata: { exit: 127 },
        content: [{ type: 'text', text: 'zsh:1: command not found: yt\n' }],
      }),
      toolPart('shell', {
        status: 'completed',
        input: { command: 'bash -c "foo --bar"' },
        metadata: { exit: 127 },
        content: [{ type: 'text', text: 'bash: line 1: foo: command not found\n' }],
      }),
      toolPart('shell', {
        status: 'completed',
        input: { command: 'grep nope file.txt' },
        metadata: { exit: 1 },
        content: [{ type: 'text', text: '' }],
      }),
    ),
  ];

  const res = analyzeSessionUsage(messages, { mcpServers: MCP_SERVERS });
  assert.equal(res.tools.totalCalls, 0);
  assert.equal(res.shell.totalCalls, 2);
  assert.deepEqual(res.shell.items, [
    { name: 'bash', calls: 1, errors: 0 },
    { name: 'grep', calls: 1, errors: 0 },
  ]);
  assert.equal(res.totalMisses, 2);
  assert.deepEqual(res.shell.misses, [
    { name: 'foo', reason: 'cmd not found', count: 1 },
    { name: 'yt', reason: 'cmd not found', count: 1 },
  ]);
});

test('analyzeSessionUsage ignores "command not found" text when shell exits 0', () => {
  const messages = [
    assistantMsg(
      toolPart('shell', {
        status: 'completed',
        input: { command: 'node --test usage.test.mjs' },
        metadata: { exit: 0 },
        content: [{ type: 'text', text: '✔ detects shell command not found (exit 127)\nzsh:1: command not found: yt\n' }],
      }),
      toolPart('shell', {
        status: 'completed',
        input: { command: 'grep "command not found" file.txt' },
        metadata: { exit: 1 },
        content: [{ type: 'text', text: 'some prose mentioning command not found here\n' }],
      }),
    ),
  ];

  const res = analyzeSessionUsage(messages, { mcpServers: MCP_SERVERS });
  assert.equal(res.totalMisses, 0);
  assert.deepEqual(res.shell.misses, []);
});

test('analyzeSessionUsage detects Code Mode failures reported as completed with metadata.error', () => {
  const messages = [
    assistantMsg(
      toolPart('execute', {
        status: 'completed',
        input: { code: 'return await tools.figma.get_screenshot({})' },
        metadata: { error: true, toolCalls: [] },
        content: [{ type: 'text', text: "TypeError: Cannot read properties of undefined (reading 'get_screenshot')" }],
      }),
      toolPart('execute', {
        status: 'completed',
        input: {
          code: 'await tools["chrome-devtools"].click({});\n// tools.youtrack.list()\nreturn await tools.figma.get_metadata({});',
        },
        metadata: {
          error: true,
          toolCalls: [{ tool: 'chrome-devtools.click', status: 'completed', input: {} }],
        },
        content: [{ type: 'text', text: "TypeError: Cannot read properties of undefined (reading 'get_metadata')" }],
      }),
    ),
  ];

  const res = analyzeSessionUsage(messages, { mcpServers: MCP_SERVERS });
  assert.equal(res.codeMode.totalCalls, 0);
  assert.deepEqual(res.mcp.items, [{ name: 'chrome-devtools · click', server: 'chrome-devtools', calls: 1, errors: 0 }]);
  assert.deepEqual(res.mcp.misses, [{ name: 'figma', server: 'figma', reason: 'disabled', count: 2 }]);
  assert.equal(res.totalMisses, 2);
});

test('analyzeSessionUsage does not blame unrelated namespaces in comments on generic execute errors', () => {
  const messages = [
    assistantMsg(
      toolPart('execute', {
        status: 'completed',
        input: { code: '// tools.figma.get_screenshot()\nconst x = {}; return x.missing();' },
        metadata: { error: true, toolCalls: [] },
        content: [{ type: 'text', text: 'TypeError: x.missing is not a function' }],
      }),
    ),
  ];

  const res = analyzeSessionUsage(messages, { mcpServers: MCP_SERVERS });
  assert.equal(res.totalMisses, 0);
  assert.deepEqual(res.mcp.misses, []);
  assert.deepEqual(res.codeMode.items, [{ name: 'execute', calls: 1, errors: 1 }]);
});

test('analyzeSessionUsage requires both exit 127 and command-not-found diagnostic for shell misses', () => {
  const messages = [
    assistantMsg(
      toolPart('shell', {
        status: 'completed',
        input: { command: "sh -c 'exit 127'" },
        metadata: { exit: 127 },
        content: [{ type: 'text', text: '' }],
      }),
      toolPart('shell', {
        status: 'completed',
        input: { command: 'echo "bash: foo: command not found" && exit 1' },
        metadata: { exit: 1 },
        content: [{ type: 'text', text: 'bash: foo: command not found\n' }],
      }),
    ),
  ];

  const res = analyzeSessionUsage(messages, { mcpServers: MCP_SERVERS });
  assert.equal(res.totalMisses, 0);
  assert.deepEqual(res.shell.misses, []);
});

test('analyzeSessionUsage recognizes actual OpenCode v2.5.1 miss error messages', () => {
  const messages = [
    assistantMsg(
      toolPart('skill', {
        status: 'error',
        input: { id: 'nonexistent-skill' },
        error: { type: 'tool.execution', message: 'Unable to load skill nonexistent-skill' },
      }),
      toolPart('nonexistent_tool', {
        status: 'error',
        input: {},
        error: { type: 'tool.execution', message: 'No tool named "nonexistent_tool" is currently available' },
      }),
      toolPart('figma_get_screenshot', {
        status: 'error',
        input: {},
        error: { type: 'tool.execution', message: 'MCP server "figma" is not available' },
      }),
    ),
  ];

  const res = analyzeSessionUsage(messages, { mcpServers: MCP_SERVERS });
  assert.equal(res.totalMisses, 3);
  assert.deepEqual(res.skills.misses, [{ name: 'nonexistent-skill', reason: 'not found', count: 1 }]);
  assert.deepEqual(res.tools.misses, [{ name: 'nonexistent_tool', reason: 'not found', count: 1 }]);
  assert.deepEqual(res.mcp.misses, [{ name: 'figma · get_screenshot', server: 'figma', reason: 'disabled', count: 1 }]);
});

test('analyzeSessionUsage handles streaming and partial tool parts without throwing or false errors', () => {
  const messages = [
    assistantMsg(
      { type: 'tool', id: 'p1', name: 'read', state: { status: 'streaming' }, time: { created: 1 } },
      { type: 'tool', id: 'p2', name: 'skill', state: { status: 'running' }, time: { created: 2 } },
      { type: 'tool', id: 'p3', name: 'subagent', state: { status: 'running', input: {} }, time: { created: 3 } },
      { type: 'tool', id: 'p4', name: 'execute', state: { status: 'running', input: { code: '' } }, time: { created: 4 } },
      { type: 'tool', id: 'p5', name: 'shell', state: undefined, time: { created: 5 } },
    ),
  ];

  const res = analyzeSessionUsage(messages, { mcpServers: MCP_SERVERS });
  assert.equal(res.totalMisses, 0);
  assert.equal(res.tools.items.find((i) => i.name === 'read')?.errors, 0);
  assert.equal(res.shell.items.find((i) => i.name === 'shell')?.errors, 0);
});

test('formatHeaderSummary formats collapsed empty, collapsed populated, miss badge, and expanded states', () => {
  const empty = analyzeSessionUsage([]);
  assert.deepEqual(formatHeaderSummary(empty, { collapsed: true }), {
    label: '▶ Session usage · empty',
    missBadge: undefined,
  });
  assert.deepEqual(formatHeaderSummary(empty, { collapsed: false }), {
    label: '▼ Session usage',
    missBadge: undefined,
  });

  const compactFit = {
    skills: { totalCalls: 2, items: [], misses: [] },
    mcp: { totalCalls: 0, items: [], misses: [] },
    codeMode: { totalCalls: 0, items: [], misses: [] },
    subagents: { totalCalls: 0, items: [], misses: [] },
    tools: { totalCalls: 14, items: [], misses: [] },
    totalMisses: 1,
    isEmpty: false,
  };
  assert.deepEqual(formatHeaderSummary(compactFit, { collapsed: true }), {
    label: '▶ Session usage · 2s 14t',
    missBadge: '· 1 miss',
  });

  const populated = {
    skills: { totalCalls: 2, items: [], misses: [] },
    mcp: { totalCalls: 3, items: [], misses: [] },
    codeMode: { totalCalls: 0, items: [], misses: [] },
    subagents: { totalCalls: 1, items: [], misses: [] },
    tools: { totalCalls: 14, items: [], misses: [] },
    totalMisses: 1,
    isEmpty: false,
  };
  assert.deepEqual(formatHeaderSummary(populated, { collapsed: true }), {
    label: '▶ Usage · 1a 2s 3m 14t',
    missBadge: '· 1 miss',
  });

  const multiMiss = { ...populated, codeMode: { totalCalls: 2, items: [], misses: [] }, totalMisses: 3 };
  const multiHeader = formatHeaderSummary(multiMiss, { collapsed: true, maxWidth: 38 });
  assert.equal(multiHeader.missBadge, '· 3 misses');
  assert.ok(
    multiHeader.label.length + 1 + multiHeader.missBadge.length <= 38,
    `collapsed header + miss badge exceeds 38 cols: "${multiHeader.label} ${multiHeader.missBadge}"`,
  );
  assert.deepEqual(formatHeaderSummary(multiMiss, { collapsed: false }), {
    label: '▼ Session usage',
    missBadge: undefined,
  });
});

test('formatSidebarSections hides empty buckets, lists each item on its own line, and highlights misses', () => {
  const usage = {
    skills: {
      totalCalls: 2,
      items: [
        { name: 'brainstorming', calls: 1, errors: 0 },
        { name: 'opencode', calls: 1, errors: 0 },
      ],
      misses: [{ name: 'missing-skill', reason: 'not found', count: 1 }],
    },
    mcp: {
      totalCalls: 2,
      items: [{ name: 'figma · get_screenshot', server: 'figma', calls: 2, errors: 0 }],
      misses: [],
    },
    codeMode: { totalCalls: 0, items: [], misses: [] },
    subagents: {
      totalCalls: 2,
      items: [{ name: 'explore', calls: 2, errors: 0 }],
      misses: [{ name: 'ci', reason: 'denied', count: 2 }],
    },
    tools: {
      totalCalls: 9,
      items: [
        { name: 'read', calls: 6, errors: 0 },
        { name: 'edit', calls: 2, errors: 1 },
        { name: 'glob', calls: 1, errors: 0 },
      ],
      misses: [],
    },
    shell: {
      totalCalls: 5,
      items: [
        { name: 'git', calls: 3, errors: 0 },
        { name: 'node', calls: 2, errors: 0 },
      ],
      misses: [{ name: 'foo', reason: 'cmd not found', count: 1 }],
    },
    totalMisses: 4,
    isEmpty: false,
  };

  const sections = formatSidebarSections(usage, { maxWidth: 38 });
  assert.deepEqual(
    sections.map((s) => s.title),
    ['Subagents (2)', 'Skills (2)', 'MCP (2)', 'Tools (9)', 'Shell (5)'],
  );
  assert.deepEqual(sections[0].lines, [
    { text: '  explore ×2', tone: 'muted' },
    { text: '  ci · denied ×2', tone: 'error' },
  ]);
  assert.deepEqual(sections[1].lines, [
    { text: '  brainstorming ×1', tone: 'muted' },
    { text: '  opencode ×1', tone: 'muted' },
    { text: '  missing-skill · not found', tone: 'warning' },
  ]);
  assert.deepEqual(sections[3].lines, [
    { text: '  read ×6', tone: 'muted' },
    { text: '  edit ×2 (1 err)', tone: 'muted' },
    { text: '  glob ×1', tone: 'muted' },
  ]);
  assert.deepEqual(sections[4].lines, [
    { text: '  git ×3', tone: 'muted' },
    { text: '  node ×2', tone: 'muted' },
    { text: '  foo · cmd not found', tone: 'warning' },
  ]);
});

test('formatSidebarSections truncates long names to fit maxWidth', () => {
  const usage = {
    skills: { totalCalls: 0, items: [], misses: [] },
    mcp: {
      totalCalls: 1,
      items: [{ name: 'chrome-devtools · very_long_screenshot_capture_tool_name', server: 'chrome-devtools', calls: 12, errors: 1 }],
      misses: [{ name: 'super-long-disabled-mcp-server-identifier', server: 'x', reason: 'disabled', count: 1 }],
    },
    codeMode: { totalCalls: 0, items: [], misses: [] },
    subagents: { totalCalls: 0, items: [], misses: [] },
    tools: { totalCalls: 0, items: [], misses: [] },
    totalMisses: 1,
    isEmpty: false,
  };

  const sections = formatSidebarSections(usage, { maxWidth: 38 });
  assert.equal(sections.length, 1);
  for (const line of sections[0].lines) {
    assert.ok(line.text.length <= 38, `line exceeds 38 chars: "${line.text}" (${line.text.length})`);
    assert.ok(line.text.includes('…'), `expected truncation ellipsis in "${line.text}"`);
  }
});
