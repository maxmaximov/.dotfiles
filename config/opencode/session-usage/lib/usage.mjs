// lib/usage.mjs
// Pure analyzer for current-session OpenCode usage (skills, MCP, Code Mode, subagents, tools).

const PERMISSION_RE = /\b(permission\s+denied|denied\s+by\s+permission|not\s+allowed|forbidden)\b/i;
const UNKNOWN_TOOL_RE =
  /\b(unknown\s+tool|tool\b[^.\n]*\bnot\s+found|no\s+such\s+tool|no\s+tool\s+named\b[^.\n]*\bavailable|mcp\s+server\b[^.\n]*\bnot\s+available)\b/i;
const SKILL_NOT_FOUND_RE = /\b(skill\b[^.\n]*\bnot\s+found|not\s+found|no\s+such\s+skill|unable\s+to\s+load\s+skill)\b/i;
const CODE_MODE_PROP_RE = /reading\s+['"]([^'"]+)['"]|\btools(?:\.([a-zA-Z_$][\w$-]*)|\['([^']+)'\]|\["([^"]+)"\])\s*(?:\.([a-zA-Z_$][\w$-]*)|\['([^']+)'\]|\["([^"]+)"\])\s+is\s+not\s+a\s+function/i;
const CODE_MODE_NAMED_MCP_RE = /mcp\s+server\s+["']([^"']+)["']\s+is\s+not\s+available/i;
const CODE_MODE_NAMED_TOOL_RE = /no\s+tool\s+named\s+["']([^"']+)["']\s+is\s+currently\s+available/i;
const TOOLS_MEMBER_RE =
  /\btools(?:\.([a-zA-Z_$][\w$-]*)|\['([^']+)'\]|\["([^"]+)"\])\s*(?:\.([a-zA-Z_$][\w$-]*)|\['([^']+)'\]|\["([^"]+)"\])/g;

const SHELL_CMD_NOT_FOUND_PATTERNS = [
  /command\s+not\s+found:\s*([^\s'":;]+)/i,
  /(?:^|:\s+)([^\s'":;]+):\s*command\s+not\s+found/im,
  /(?:^|:\s+)([^\s'":;]+):\s*not\s+found\b/im,
];
const STRICT_SHELL_LINE_RE =
  /^(?:zsh|bash|sh|dash|fish)(?::\s*line\s*\d+|:\d+)?:\s*(?:command\s+not\s+found:\s*([^\s'":;]+)|([^\s'":;]+):\s*(?:command\s+)?not\s+found\b)/im;

const SHELL_KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'fi', 'for', 'while', 'until', 'do', 'done', 'case', 'esac', 'in', '{', '}', '!']);
const SHELL_HEADER_KEYWORDS = new Set(['for', 'select', 'case']);
const SHELL_WRAPPERS = new Set(['env', 'command', 'nohup', 'time', 'builtin', 'exec', 'sudo']);
const SHELL_NOISE = new Set(['true', 'false', '[', '[[', ':', '.']);
const ENV_ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
const REDIR_RE = /^\d*(?:>>?|<<?|<>|&>|>&|<&)/;
const VALID_CMD_RE = /^[A-Za-z0-9_@][A-Za-z0-9._@+-]*$/;

function createBucket() {
  return { items: new Map(), misses: new Map(), totalCalls: 0 };
}

function addItem(bucket, name, { error = false, server } = {}) {
  bucket.totalCalls += 1;
  const existing = bucket.items.get(name);
  if (existing) {
    existing.calls += 1;
    if (error) existing.errors += 1;
    return;
  }
  const entry = { name, calls: 1, errors: error ? 1 : 0 };
  if (server !== undefined) entry.server = server;
  bucket.items.set(name, entry);
}

function addMiss(bucket, name, reason, { server } = {}) {
  const key = `${name}\0${reason}`;
  const existing = bucket.misses.get(key);
  if (existing) {
    existing.count += 1;
    return;
  }
  const entry = { name, reason, count: 1 };
  if (server !== undefined) entry.server = server;
  bucket.misses.set(key, entry);
}

function finalizeBucket(bucket) {
  const items = [...bucket.items.values()].sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name));
  const misses = [...bucket.misses.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return { totalCalls: bucket.totalCalls, items, misses };
}

function normalizeKey(name) {
  return name.toLowerCase().replace(/-/g, '_');
}

function buildServerIndex(mcpServers) {
  const servers = (Array.isArray(mcpServers) ? mcpServers : [])
    .filter((s) => s && typeof s.name === 'string' && s.name.length > 0)
    .map((s) => ({
      name: s.name,
      norm: normalizeKey(s.name),
      status: typeof s.status?.status === 'string' ? s.status.status : undefined,
    }))
    .sort((a, b) => b.name.length - a.name.length);

  const byNorm = new Map();
  for (const s of servers) {
    if (!byNorm.has(s.norm)) byNorm.set(s.norm, s);
  }
  return { servers, byNorm };
}

function matchDirectMcpTool(toolName, serverIndex) {
  for (const server of serverIndex.servers) {
    const prefix = `${server.name}_`;
    if (toolName.startsWith(prefix) && toolName.length > prefix.length) {
      return { server, tool: toolName.slice(prefix.length) };
    }
  }
  return undefined;
}

function matchCodeModeMcp(qualifiedTool, serverIndex) {
  const dot = qualifiedTool.indexOf('.');
  if (dot <= 0) return undefined;
  const ns = qualifiedTool.slice(0, dot);
  const rest = qualifiedTool.slice(dot + 1);
  const server = serverIndex.byNorm.get(normalizeKey(ns));
  if (!server) return undefined;
  return { server, tool: rest };
}

function isPermissionError(error) {
  if (!error) return false;
  if (error.type === 'permission' || error.type === 'permission.denied') return true;
  return typeof error.message === 'string' && PERMISSION_RE.test(error.message);
}

function textFromContent(content) {
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => (part && part.type === 'text' && typeof part.text === 'string' ? part.text : ''))
    .filter(Boolean)
    .join('\n');
}

function extractMissingShellCommand(state) {
  const exit = state?.metadata?.exit;
  const text = [textFromContent(state?.content), typeof state?.error?.message === 'string' ? state.error.message : '']
    .filter(Boolean)
    .join('\n');

  if (typeof exit === 'number') {
    if (exit !== 127) return undefined;
    for (const pattern of SHELL_CMD_NOT_FOUND_PATTERNS) {
      const match = pattern.exec(text);
      if (match?.[1]) return match[1];
    }
    return undefined;
  }

  const strict = STRICT_SHELL_LINE_RE.exec(text);
  return strict?.[1] ?? strict?.[2] ?? undefined;
}

function stripJsComments(code) {
  return code.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}

function findMissingCodeModeTarget(errMsg, code, succeededNamespaces) {
  const namedMcp = CODE_MODE_NAMED_MCP_RE.exec(errMsg);
  if (namedMcp?.[1]) return { ns: namedMcp[1] };

  const namedTool = CODE_MODE_NAMED_TOOL_RE.exec(errMsg);
  if (namedTool?.[1]) {
    const dot = namedTool[1].indexOf('.');
    return { ns: dot > 0 ? namedTool[1].slice(0, dot) : namedTool[1] };
  }

  const propMatch = CODE_MODE_PROP_RE.exec(errMsg);
  if (!propMatch) return undefined;

  const directNs = propMatch[2] ?? propMatch[3] ?? propMatch[4];
  if (directNs) return { ns: directNs };

  const missingProp = propMatch[1];
  if (!missingProp || typeof code !== 'string' || !code) return undefined;

  const cleaned = stripJsComments(code);
  for (const match of cleaned.matchAll(TOOLS_MEMBER_RE)) {
    const ns = match[1] ?? match[2] ?? match[3];
    const prop = match[4] ?? match[5] ?? match[6];
    if (ns && prop === missingProp && !succeededNamespaces.has(normalizeKey(ns))) {
      return { ns };
    }
  }
  return undefined;
}

function handleSkillTool(part, bucket) {
  const state = part.state ?? {};
  const name =
    (typeof state.input?.id === 'string' && state.input.id.trim()) ||
    (typeof state.metadata?.name === 'string' && state.metadata.name.trim()) ||
    undefined;

  if (state.status === 'error') {
    const err = state.error;
    const label = name ?? 'skill';
    if (isPermissionError(err)) {
      addMiss(bucket, label, 'denied');
      return;
    }
    if (typeof err?.message === 'string' && SKILL_NOT_FOUND_RE.test(err.message)) {
      addMiss(bucket, label, 'not found');
      return;
    }
    addItem(bucket, label, { error: true });
    return;
  }

  if (name) addItem(bucket, name);
}

function handleSubagentTool(part, bucket) {
  const state = part.state ?? {};
  const name = (typeof state.input?.agent === 'string' && state.input.agent.trim()) || 'subagent';

  if (state.status === 'error') {
    if (isPermissionError(state.error)) {
      addMiss(bucket, name, 'denied');
      return;
    }
    if (typeof state.error?.message === 'string' && /\bnot\s+found|unknown\s+agent\b/i.test(state.error.message)) {
      addMiss(bucket, name, 'not found');
      return;
    }
    addItem(bucket, name, { error: true });
    return;
  }

  addItem(bucket, name);
}

function handleExecuteTool(part, mcpBucket, codeModeBucket, serverIndex) {
  const state = part.state ?? {};
  const toolCalls = Array.isArray(state.metadata?.toolCalls) ? state.metadata.toolCalls : [];
  const succeededNamespaces = new Set();
  let recordedCalls = 0;
  let hadToolCallError = false;

  for (const call of toolCalls) {
    if (!call || typeof call.tool !== 'string' || !call.tool) continue;
    recordedCalls += 1;
    const isErr = call.status === 'error';
    if (isErr) hadToolCallError = true;
    const dot = call.tool.indexOf('.');
    if (!isErr && dot > 0) succeededNamespaces.add(normalizeKey(call.tool.slice(0, dot)));

    const mcpMatch = matchCodeModeMcp(call.tool, serverIndex);
    if (mcpMatch) {
      addItem(mcpBucket, `${mcpMatch.server.name} · ${mcpMatch.tool}`, {
        error: isErr,
        server: mcpMatch.server.name,
      });
    } else {
      addItem(codeModeBucket, call.tool, { error: isErr });
    }
  }

  const isFailure = state.status === 'error' || state.metadata?.error === true;
  if (isFailure) {
    if (hadToolCallError) return;
    const err = state.error;
    if (isPermissionError(err)) {
      addMiss(codeModeBucket, 'execute', 'denied');
      return;
    }
    const errMsg = [typeof err?.message === 'string' ? err.message : '', textFromContent(state.content)]
      .filter(Boolean)
      .join('\n');
    const target = findMissingCodeModeTarget(errMsg, state.input?.code, succeededNamespaces);
    if (target) {
      const server = serverIndex.byNorm.get(normalizeKey(target.ns));
      if (server) {
        addMiss(mcpBucket, server.name, server.status === 'disabled' ? 'disabled' : 'not found', {
          server: server.name,
        });
      } else {
        addMiss(codeModeBucket, target.ns, 'not found');
      }
      return;
    }
    addItem(codeModeBucket, 'execute', { error: true });
    return;
  }

  if (recordedCalls === 0) {
    addItem(codeModeBucket, 'execute');
  }
}

function findHeredocsInLine(line) {
  const specs = [];
  let quote;
  let escaped = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) break;

    if (ch === '<' && line[i + 1] === '<' && line[i + 2] !== '<') {
      let j = i + 2;
      let stripTabs = false;
      if (line[j] === '-') {
        stripTabs = true;
        j += 1;
      }
      while (j < line.length && (line[j] === ' ' || line[j] === '\t')) j += 1;
      let delim = '';
      if (line[j] === "'" || line[j] === '"') {
        const q = line[j];
        j += 1;
        while (j < line.length && line[j] !== q) {
          delim += line[j];
          j += 1;
        }
        if (line[j] === q) j += 1;
      } else {
        while (j < line.length && !/[\s;&|<>()]/.test(line[j])) {
          if (line[j] === '\\' && j + 1 < line.length) j += 1;
          delim += line[j];
          j += 1;
        }
      }
      if (delim) specs.push({ delim, stripTabs });
      i = j - 1;
    }
  }
  return specs;
}

function stripHeredocs(command) {
  if (!command.includes('<<')) return command;
  const lines = command.split('\n');
  const kept = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    kept.push(line);
    const heredocs = findHeredocsInLine(line);
    i += 1;
    for (const { delim, stripTabs } of heredocs) {
      while (i < lines.length) {
        const candidate = stripTabs ? lines[i].replace(/^\t+/, '') : lines[i];
        i += 1;
        if (candidate === delim) break;
      }
    }
  }

  return kept.join('\n');
}

function splitShellSegments(command) {
  const source = stripHeredocs(command);
  const segments = [];
  let current = '';
  let quote;
  let escaped = false;

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      current += ch;
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = undefined;
      current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === '#' && (i === 0 || /\s/.test(source[i - 1]))) {
      while (i < source.length && source[i] !== '\n') i += 1;
      if (current.trim()) segments.push(current.trim());
      current = '';
      continue;
    }
    if (ch === '\n' || ch === ';' || ch === '|') {
      if (current.trim()) segments.push(current.trim());
      current = '';
      if (ch === '|' && source[i + 1] === '|') i += 1;
      continue;
    }
    if (ch === '&' && source[i + 1] === '&') {
      if (current.trim()) segments.push(current.trim());
      current = '';
      i += 1;
      continue;
    }
    current += ch;
  }
  if (current.trim()) segments.push(current.trim());
  return segments;
}

function tokenizeSegment(segment) {
  const tokens = [];
  let current = '';
  let quote;
  let escaped = false;

  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = undefined;
      else current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    if ((ch === '(' || ch === ')') && !current) {
      continue;
    }
    current += ch;
  }
  if (current) tokens.push(current);
  return tokens;
}

function extractCommandName(segment) {
  const tokens = tokenizeSegment(segment);
  if (tokens.length > 0 && SHELL_HEADER_KEYWORDS.has(tokens[0])) return undefined;
  let i = 0;
  while (i < tokens.length) {
    const tok = tokens[i];
    if (SHELL_KEYWORDS.has(tok) || ENV_ASSIGN_RE.test(tok)) {
      i += 1;
      continue;
    }
    if (REDIR_RE.test(tok)) {
      i += /^(?:\d*(?:>>?|<<?|<>|&>|>&|<&))$/.test(tok) ? 2 : 1;
      continue;
    }
    if (SHELL_WRAPPERS.has(tok)) {
      i += 1;
      while (i < tokens.length && (tokens[i].startsWith('-') || ENV_ASSIGN_RE.test(tokens[i]))) {
        i += tokens[i] === '-u' ? 2 : 1;
      }
      continue;
    }
    const base = tok.includes('/') ? tok.slice(tok.lastIndexOf('/') + 1) : tok;
    if (!base || SHELL_NOISE.has(base) || !VALID_CMD_RE.test(base)) return undefined;
    return base;
  }
  return undefined;
}

export function extractShellCommands(command) {
  if (typeof command !== 'string' || !command.trim()) return [];
  const commands = [];
  for (const segment of splitShellSegments(command)) {
    const name = extractCommandName(segment);
    if (name) commands.push(name);
  }
  return commands;
}

function handleShellTool(part, shellBucket) {
  const state = part.state ?? {};
  const commands = extractShellCommands(state.input?.command);

  if (state.status === 'error') {
    if (isPermissionError(state.error)) {
      addMiss(shellBucket, commands[0] ?? 'shell', 'denied');
      return;
    }
    if (commands.length === 0) {
      addItem(shellBucket, 'shell', { error: true });
      return;
    }
    for (const cmd of commands) addItem(shellBucket, cmd, { error: true });
    return;
  }

  const missingCmd = state.status === 'completed' ? extractMissingShellCommand(state) : undefined;
  if (missingCmd !== undefined) {
    addMiss(shellBucket, missingCmd, 'cmd not found');
  }

  const normalCommands = missingCmd !== undefined ? commands.filter((cmd) => cmd !== missingCmd) : commands;
  if (normalCommands.length > 0) {
    for (const cmd of normalCommands) addItem(shellBucket, cmd);
  } else if (missingCmd === undefined) {
    addItem(shellBucket, 'shell');
  }
}

function handleOtherTool(part, mcpBucket, toolsBucket, serverIndex) {
  const state = part.state ?? {};
  const toolName = part.name;
  const mcpMatch = matchDirectMcpTool(toolName, serverIndex);

  if (mcpMatch) {
    const label = `${mcpMatch.server.name} · ${mcpMatch.tool}`;
    if (state.status === 'error') {
      if (isPermissionError(state.error)) {
        addMiss(mcpBucket, label, 'denied', { server: mcpMatch.server.name });
        return;
      }
      if (typeof state.error?.message === 'string' && UNKNOWN_TOOL_RE.test(state.error.message)) {
        addMiss(mcpBucket, label, mcpMatch.server.status === 'disabled' ? 'disabled' : 'not found', {
          server: mcpMatch.server.name,
        });
        return;
      }
      addItem(mcpBucket, label, { error: true, server: mcpMatch.server.name });
      return;
    }
    addItem(mcpBucket, label, { server: mcpMatch.server.name });
    return;
  }

  if (state.status === 'error') {
    if (isPermissionError(state.error)) {
      addMiss(toolsBucket, toolName, 'denied');
      return;
    }
    if (typeof state.error?.message === 'string' && UNKNOWN_TOOL_RE.test(state.error.message)) {
      addMiss(toolsBucket, toolName, 'not found');
      return;
    }
    addItem(toolsBucket, toolName, { error: true });
    return;
  }

  addItem(toolsBucket, toolName);
}

function chronologicalMessages(messages) {
  if (!Array.isArray(messages) || messages.length < 2) return Array.isArray(messages) ? messages : [];
  const first = messages[0]?.time?.created;
  const last = messages[messages.length - 1]?.time?.created;
  return typeof first === 'number' && typeof last === 'number' && first > last ? [...messages].reverse() : messages;
}

export function analyzeSessionUsage(messages, { mcpServers = [] } = {}) {
  const serverIndex = buildServerIndex(mcpServers);
  const skills = createBucket();
  const mcp = createBucket();
  const codeMode = createBucket();
  const subagents = createBucket();
  const tools = createBucket();
  const shell = createBucket();

  // Deduplicate adjacent user.skills attachment + type:'skill' message for the same manual activation.
  const pendingManualSkills = new Set();

  for (const msg of chronologicalMessages(messages)) {
    if (!msg || typeof msg !== 'object') continue;

    if (msg.type === 'user') {
      pendingManualSkills.clear();
      if (Array.isArray(msg.skills)) {
        for (const attachment of msg.skills) {
          const id =
            (typeof attachment?.id === 'string' && attachment.id.trim()) ||
            (typeof attachment?.skill === 'string' && attachment.skill.trim()) ||
            (typeof attachment?.name === 'string' && attachment.name.trim());
          if (id) {
            addItem(skills, id);
            pendingManualSkills.add(id);
          }
        }
      }
      continue;
    }

    if (msg.type === 'skill') {
      const id =
        (typeof msg.skill === 'string' && msg.skill.trim()) ||
        (typeof msg.name === 'string' && msg.name.trim());
      if (id) {
        if (pendingManualSkills.has(id)) {
          pendingManualSkills.delete(id);
        } else {
          addItem(skills, id);
        }
      }
      continue;
    }

    pendingManualSkills.clear();
    if (msg.type !== 'assistant' || !Array.isArray(msg.content)) continue;

    for (const part of msg.content) {
      if (!part || part.type !== 'tool' || typeof part.name !== 'string' || !part.name) continue;
      if (part.name === 'skill') handleSkillTool(part, skills);
      else if (part.name === 'subagent') handleSubagentTool(part, subagents);
      else if (part.name === 'execute') handleExecuteTool(part, mcp, codeMode, serverIndex);
      else if (part.name === 'shell') handleShellTool(part, shell);
      else handleOtherTool(part, mcp, tools, serverIndex);
    }
  }

  const out = {
    skills: finalizeBucket(skills),
    mcp: finalizeBucket(mcp),
    codeMode: finalizeBucket(codeMode),
    subagents: finalizeBucket(subagents),
    tools: finalizeBucket(tools),
    shell: finalizeBucket(shell),
  };

  const buckets = [out.skills, out.mcp, out.codeMode, out.subagents, out.tools, out.shell];
  const totalMisses = buckets.reduce((sum, bucket) => sum + bucket.misses.reduce((s, m) => s + m.count, 0), 0);
  const totalCalls = buckets.reduce((sum, bucket) => sum + bucket.totalCalls, 0);

  return {
    ...out,
    totalMisses,
    isEmpty: totalCalls === 0 && totalMisses === 0,
  };
}

const DEFAULT_MAX_WIDTH = 38;
const INDENT = '  ';

function truncate(text, maxWidth) {
  if (text.length <= maxWidth) return text;
  if (maxWidth <= 1) return '…'.slice(0, Math.max(0, maxWidth));
  return `${text.slice(0, maxWidth - 1)}…`;
}

function formatWithSuffix(prefix, name, suffix, maxWidth) {
  const full = `${prefix}${name}${suffix}`;
  if (full.length <= maxWidth) return full;
  const available = maxWidth - prefix.length - suffix.length;
  if (available >= 4) return `${prefix}${truncate(name, available)}${suffix}`;
  return truncate(full, maxWidth);
}

function formatItemLine(item, maxWidth) {
  const err = item.errors > 0 ? ` (${item.errors} err)` : '';
  const suffix = ` ×${item.calls}${err}`;
  return formatWithSuffix(INDENT, item.name, suffix, maxWidth);
}

function formatMissLine(miss, maxWidth) {
  const count = miss.count > 1 ? ` ×${miss.count}` : '';
  const suffix = ` · ${miss.reason}${count}`;
  return formatWithSuffix(INDENT, miss.name, suffix, maxWidth);
}

const SECTION_SPECS = [
  { key: 'subagents', label: 'Subagents', unit: 'a' },
  { key: 'skills', label: 'Skills', unit: 's' },
  { key: 'mcp', label: 'MCP', unit: 'm' },
  { key: 'codeMode', label: 'Code Mode', unit: 'cm' },
  { key: 'tools', label: 'Tools', unit: 't' },
  { key: 'shell', label: 'Shell', unit: 'sh' },
];

export function formatHeaderSummary(usage, { collapsed = true, maxWidth = DEFAULT_MAX_WIDTH } = {}) {
  if (!collapsed) {
    return { label: truncate('▼ Session usage', maxWidth), missBadge: undefined };
  }
  if (!usage || usage.isEmpty) {
    return { label: truncate('▶ Session usage · empty', maxWidth), missBadge: undefined };
  }
  const parts = [];
  for (const spec of SECTION_SPECS) {
    const count = usage[spec.key]?.totalCalls ?? 0;
    if (count > 0) parts.push(`${count}${spec.unit}`);
  }

  const missBadge =
    usage.totalMisses > 0 ? `· ${usage.totalMisses} ${usage.totalMisses === 1 ? 'miss' : 'misses'}` : undefined;
  const budget = missBadge ? Math.max(0, maxWidth - missBadge.length - 1) : maxWidth;
  const counts = parts.join(' ');
  const full = counts ? `▶ Session usage · ${counts}` : '▶ Session usage';
  if (full.length <= budget) return { label: full, missBadge };

  const compact = counts ? `▶ Usage · ${counts}` : '▶ Usage';
  return { label: truncate(compact, budget), missBadge };
}

export function formatSidebarSections(usage, { maxWidth = DEFAULT_MAX_WIDTH } = {}) {
  if (!usage) return [];
  const sections = [];

  for (const spec of SECTION_SPECS) {
    const bucket = usage[spec.key];
    if (!bucket || (bucket.items.length === 0 && bucket.misses.length === 0)) continue;

    const lines = bucket.items.map((item) => ({ text: formatItemLine(item, maxWidth), tone: 'muted' }));
    for (const miss of bucket.misses) {
      lines.push({
        text: formatMissLine(miss, maxWidth),
        tone: miss.reason === 'denied' ? 'error' : 'warning',
      });
    }

    sections.push({
      title: `${spec.label} (${bucket.totalCalls})`,
      lines,
    });
  }

  return sections;
}
