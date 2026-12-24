import fs from 'node:fs';
import path from 'node:path';

export function walkJsonlFiles(dir: string, maxDepth = 4): string[] {
  if (maxDepth < 0 || !fs.existsSync(dir)) {
    return [];
  }
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkJsonlFiles(full, maxDepth - 1));
    } else if (entry.isFile() && entry.name.endsWith('.jsonl')) {
      results.push(full);
    }
  }
  return results;
}
