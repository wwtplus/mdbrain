export interface RedactResult {
  text: string;
  redactionCount: number;
}

const REDACTION_RULES: Array<{ name: string; pattern: RegExp; replacement: string }> = [
  {
    name: 'pem-private-key',
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: '[REDACTED:PRIVATE_KEY]',
  },
  {
    name: 'bearer-token',
    pattern: /\b(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi,
    replacement: '$1[REDACTED]',
  },
  {
    name: 'openai-anthropic-key',
    pattern: /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g,
    replacement: '[REDACTED:API_KEY]',
  },
  {
    name: 'google-api-key',
    pattern: /\bAIza[0-9A-Za-z_-]{20,}\b/g,
    replacement: '[REDACTED:GOOGLE_KEY]',
  },
  {
    name: 'github-token',
    pattern: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
    replacement: '[REDACTED:GITHUB_TOKEN]',
  },
  {
    name: 'slack-token',
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
    replacement: '[REDACTED:SLACK_TOKEN]',
  },
  {
    name: 'aws-access-key',
    pattern: /\bAKIA[0-9A-Z]{16}\b/g,
    replacement: '[REDACTED:AWS_KEY]',
  },
  {
    name: 'url-credentials',
    pattern: /\b(https?:\/\/)([^:\s/@]+):([^@\s/]+)@/gi,
    replacement: '$1[REDACTED]:[REDACTED]@',
  },
  {
    name: 'kv-secret',
    pattern:
      /\b((?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret[_-]?key|client[_-]?secret|password|passwd|pwd)\s*[:=]\s*["']?)([^"'\s,;}{]{6,})(["']?)/gi,
    replacement: '$1[REDACTED]$3',
  },
];

export function redactSensitiveText(input: string): RedactResult {
  let text = input;
  let redactionCount = 0;

  for (const rule of REDACTION_RULES) {
    text = text.replace(rule.pattern, (...args) => {
      redactionCount += 1;
      const fullMatch = args[0] as string;
      // Preserve capture groups for rules that use $1 / $3
      return fullMatch.replace(new RegExp(rule.pattern.source, rule.pattern.flags.replace('g', '')), rule.replacement);
    });
  }

  return { text, redactionCount };
}
