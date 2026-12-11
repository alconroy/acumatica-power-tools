// Local enterprise redaction for Copy for AI outputs.
// Masks hostnames/URLs, emails, GUIDs, IPv4 addresses, quoted business string
// literals, and opt-in captured field values while preserving Acumatica screen
// IDs, DAC/view/field names, exception types, and stack frames.

export interface RedactionCounts {
  urls: number;
  emails: number;
  guids: number;
  ips: number;
  literals: number;
  values: number;
}

export interface RedactionResult {
  text: string;
  counts: RedactionCounts;
  total: number;
  note: string;
}

/** Strips hostname, `(W(n))`, `CompanyID` and record params from an HTTP(S) URL while preserving the path and ScreenId. */
export function redactUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '[URL]';
    const path = parsed.pathname.replace(/\/\(W\(\d+\)\)/gi, '');
    const screenId = parsed.searchParams.get('ScreenId') || parsed.searchParams.get('screenId');
    const query = screenId && /^[A-Za-z0-9]{8}$/.test(screenId) ? `?ScreenId=${screenId.toUpperCase()}` : '';
    return `${parsed.protocol}//[HOST]${path}${query}`;
  } catch {
    return '[URL]';
  }
}

export function redactForAi(input: string): RedactionResult {
  let text = String(input ?? '');
  const counts: RedactionCounts = { urls: 0, emails: 0, guids: 0, ips: 0, literals: 0, values: 0 };

  const makeMap = (prefix: string) => {
    const map = new Map<string, string>();
    return (key: string) => {
      const norm = key.toLowerCase();
      if (!map.has(norm)) map.set(norm, `${prefix}_${map.size + 1}`);
      return map.get(norm)!;
    };
  };
  const userId = makeMap('USER');
  const guidId = makeMap('GUID');

  // 1. Mask opt-in captured field values on Inspect's `Value:` line (skipping already-uncaptured placeholders).
  text = text.replace(/^(Value:\s*)(.+)$/gm, (full, pre: string, val: string) => {
    if (/^(?:Not captured|Not exposed|Not applicable)/i.test(val.trim())) return full;
    counts.values++;
    return `${pre}[REDACTED] [redacted:for-ai]`;
  });

  // 2. HTTP(S) URLs (supporting nested parentheses in Acumatica /(W(n))/ paths).
  text = text.replace(/https?:\/\/(?:[^\s"'<>()\[\]]|\([^()\s"'<>]*(?:\([^()\s"'<>]*\)[^()\s"'<>]*)*\))+/gi, match => {
    counts.urls++;
    return redactUrl(match);
  });

  // 3. Email addresses -> consistent USER_N pseudonyms.
  text = text.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, match => {
    counts.emails++;
    return userId(match);
  });

  // 4. GUIDs -> consistent GUID_N pseudonyms.
  text = text.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, match => {
    counts.guids++;
    return guidId(match);
  });

  // 5. IPv4 addresses -> [IP].
  text = text.replace(/\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g, () => {
    counts.ips++;
    return '[IP]';
  });

  // 6. Single-quoted string literals inside SQL/exception messages (keeps tiny 1-2 char codes like 'SO').
  text = text.replace(/(^|[^A-Za-z0-9_])N?'((?:''|[^'\r\n])+)'/g, (match, pre: string, inner: string) => {
    if (inner.length <= 2 && /^[A-Z0-9]+$/.test(inner)) return match;
    counts.literals++;
    return `${pre}'<STR>'`;
  });

  const total = counts.urls + counts.emails + counts.guids + counts.ips + counts.literals + counts.values;
  const parts = [
    counts.values ? `${counts.values} field ${counts.values === 1 ? 'value' : 'values'}` : '',
    counts.urls ? `${counts.urls} ${counts.urls === 1 ? 'URL' : 'URLs'}` : '',
    counts.emails ? `${counts.emails} ${counts.emails === 1 ? 'email' : 'emails'}` : '',
    counts.guids ? `${counts.guids} ${counts.guids === 1 ? 'GUID' : 'GUIDs'}` : '',
    counts.ips ? `${counts.ips} ${counts.ips === 1 ? 'IP' : 'IPs'}` : '',
    counts.literals ? `${counts.literals} ${counts.literals === 1 ? 'literal' : 'literals'}` : ''
  ].filter(Boolean);
  const note = total ? `[Redacted locally for AI: ${parts.join(', ')} masked]` : '';
  return { text, counts, total, note };
}
