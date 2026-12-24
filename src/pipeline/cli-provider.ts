import { execFile, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TokenUsage } from '../core/logger.js';

export type CliProvider = 'codex' | 'agy';
export interface CliProbe {
  provider: CliProvider;
  binary?: string;
  status: 'missing' | 'broken' | 'runnable';
  login: 'chatgpt' | 'api-key' | 'signed-out' | 'unknown';
}

export const DIGEST_MARKER = '[mdbrain:internal-digest:v1]';
const TEST_PROMPT = 'Reply with exactly MDBRAIN_OK. Do not use tools.';
const CODEX_FLAGS = [
  'exec', '--ephemeral', '--ignore-user-config', '--skip-git-repo-check',
  '--sandbox', 'read-only', '--disable', 'shell_tool', '-c', 'web_search="disabled"', '-',
];
const AGY_FLAGS = [
  '--input-format', 'stream-json', '--output-format', 'stream-json',
  '--disable-slash-commands', '--sandbox', '--mode', 'plan', '--settings',
  JSON.stringify({ permissions: { deny: [
    'read_file(*)', 'write_file(*)', 'command(*)', 'mcp(*)',
    'read_url(*)', 'execute_url(*)', 'download_url(*)',
  ] } }),
];

function cliEnv(env: NodeJS.ProcessEnv) {
  // The official client owns login. Never pass through API keys or model endpoint overrides.
  const keys = ['HOME', 'PATH', 'USER', 'LANG', 'TMPDIR', 'CODEX_HOME', 'XDG_CONFIG_HOME',
    'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'SSL_CERT_FILE', 'NODE_EXTRA_CA_CERTS'];
  return Object.fromEntries(keys.filter((key) => env[key]).map((key) => [key, env[key]]));
}

export function probeCli(provider: CliProvider, env = process.env): CliProbe {
  const dirs = (env.PATH ?? '').split(path.delimiter).filter((dir) => path.isAbsolute(dir));
  // Scheduled jobs often start with a minimal PATH.
  if (env === process.env) {
    dirs.push(path.dirname(process.execPath), path.join(os.homedir(), '.local', 'bin'), '/usr/local/bin');
  }
  const candidates = new Set(dirs.map((dir) => path.join(dir, provider)));
  if (process.platform === 'darwin' && provider === 'codex' && env === process.env) {
    candidates.add('/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex');
    candidates.add('/Applications/Codex.app/Contents/Resources/codex');
  }
  const result: CliProbe = { provider, status: 'missing', login: 'unknown' };
  const options = { cwd: os.tmpdir(), env: cliEnv(env), timeout: 4000, maxBuffer: 65536, encoding: 'utf8' as const };
  for (const binary of candidates) {
    if (!fs.existsSync(binary)) continue;
    result.status = 'broken';
    if (spawnSync(binary, ['--version'], options).status !== 0) continue;
    result.binary = binary;
    result.status = 'runnable';
    if (provider === 'codex') {
      const auth = spawnSync(binary, ['login', 'status'], options);
      const info = [auth.stdout, auth.stderr].join('\n');
      if (/not logged in/i.test(info)) result.login = 'signed-out';
      else if (auth.status === 0 && /logged in (using|with) chatgpt/i.test(info)) result.login = 'chatgpt';
      else if (auth.status === 0 && /api key/i.test(info)) result.login = 'api-key';
    }
    break;
  }
  return result;
}

interface CliResult { text: string; usage?: TokenUsage }

function parseAgy(stdout: string): CliResult {
  for (const line of stdout.trim().split('\n').reverse()) {
    const event = JSON.parse(line);
    if (event.event !== 'result') continue;
    const { status, response, usage } = event.result;
    if (status !== 'SUCCESS' || typeof response !== 'string') break;
    const result: CliResult = { text: response.trim() };
    if (Number.isFinite(usage?.total_tokens)) {
      result.usage = {
        inputTokens: usage.input_tokens ?? 0,
        outputTokens: usage.output_tokens ?? 0,
        totalTokens: usage.total_tokens,
      };
    }
    return result;
  }
  throw new Error('Missing result');
}

export async function runCli(
  provider: CliProvider,
  prompt: string,
  env = process.env,
): Promise<CliResult> {
  const { binary, login } = probeCli(provider, env);
  if (!binary) throw new Error(provider + ' CLI unavailable. Check installation and PATH.');
  if (provider === 'codex' && login !== 'chatgpt') {
    throw new Error('ChatGPT login not confirmed. Check codex login status.');
  }

  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'mdbrain-cli-'));
  const message = DIGEST_MARKER + '\n' + prompt;
  const input = provider === 'codex' ? message : JSON.stringify({ event: 'user', message: { content: message } });
  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      const args = provider === 'codex' ? CODEX_FLAGS : AGY_FLAGS;
      const child = execFile(binary, args, {
        cwd, env: cliEnv(env), timeout: 120000, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024,
      }, (error, out, stderr) => {
        if (!error) return resolve(out);
        // Reduce diagnostics to known categories before leaving this boundary.
        if (error.killed) return reject(new Error('timeout'));
        if (/\b429\b|rate limit|quota exceeded/i.test(stderr)) return reject(new Error('rate limit'));
        if (/\b40[13]\b|unauthorized|not logged in/i.test(stderr)) return reject(new Error('unauthorized'));
        if (/ECONN|ENOTFOUND|network error/i.test(stderr)) return reject(new Error('network error'));
        reject(new Error('CLI failed'));
      });
      child.stdin?.on('error', () => { /* execFile handles early exits */ });
      child.stdin?.end(input + '\n');
    });
    const result = provider === 'codex' ? { text: stdout.trim() } : parseAgy(stdout);
    if (!result.text || result.text.includes(DIGEST_MARKER)) throw new Error('Invalid output');
    return result;
  } catch (err) {
    const reason = err instanceof Error && ['timeout', 'rate limit', 'unauthorized', 'network error',
      'Invalid output', 'Missing result'].includes(err.message) ? err.message : 'CLI failed';
    throw new Error(provider + ' failed (' + reason + '). Check the client with mdbrain status --test.');
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

export async function testCli(provider: CliProvider, env = process.env): Promise<TokenUsage | undefined> {
  const result = await runCli(provider, TEST_PROMPT, env);
  if (result.text !== 'MDBRAIN_OK') {
    throw new Error(provider + ' did not return the expected test response.');
  }
  return result.usage;
}
