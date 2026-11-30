import type { PostLogKind } from '@/types/marketing';

export type ClaimSeverity = 'hard' | 'soft';

export interface ClaimRule {
  id: string;
  severity: ClaimSeverity;
  label: string;
  pattern: RegExp;
  suggestion: string;
}

export interface ClaimViolation {
  ruleId: string;
  severity: ClaimSeverity;
  field: string;
  match: string;
  message: string;
  suggestion: string;
}

/**
 * Mirrors the forbidden/high-risk rows in marketing/09-claims-and-compliance.md.
 * Hard violations block approval, scheduling and publishing; drafts can still be saved.
 */
export const CLAIM_RULES: ClaimRule[] = [
  {
    id: 'X-01',
    severity: 'hard',
    label: 'Filing, GSTN or ASP claim',
    pattern:
      /\bGST\s+approved\b|\bGSTN\b|\bfile\s+GST\s+returns?\b|\bfile\s+GSTR(?:-?\s?[0-9]+[A-Z]?)?\b|\be-?filing\b/gi,
    suggestion: 'Use "GST-ready vouchers and a netted summary your CA files from".',
  },
  {
    id: 'X-02',
    severity: 'hard',
    label: 'Compliance certification',
    pattern:
      /\bMCA\s+compliant\b|\bICAI\s+approved\b|\baudit\s+certified\b|\bstatutory(?:ly)?\s+compliant\b/gi,
    suggestion: 'Use "structured records designed to support Rule 3 book-keeping".',
  },
  {
    id: 'X-03',
    severity: 'hard',
    label: 'WhatsApp automation claim',
    pattern: /\bautomated\s+WhatsApp\b|\bbulk\s+WhatsApp\b|\bverified\s+business\b/gi,
    suggestion: 'Use "click-to-send WhatsApp reminders you review before sending".',
  },
  {
    id: 'X-06',
    severity: 'hard',
    label: 'Unsupported security certification',
    pattern: /\bbank-?grade\b|\bISO\s*(?:27001|certified)\b|\b256-?bit\s+encrypt/gi,
    suggestion: 'Use "demo data stays in your browser"; production security is [CONFIRM].',
  },
  {
    id: 'X-07',
    severity: 'hard',
    label: 'Outcome guarantee',
    pattern:
      /\bsave\s+\d+\s*(?:hours?|hrs?)\b|\bzero\s+errors?\b|\bnever\s+miss\s+a\s+payment\b|\b100%\s+accurate\b/gi,
    suggestion: 'Describe the workflow: "post once", "review before sending", "built to keep Dr = Cr".',
  },
  {
    id: 'X-08',
    severity: 'hard',
    label: 'Pricing absolute',
    pattern: /\bfree\s+forever\b|\bno\s+hidden\s+costs?\b|\bmoney-?back\s+guarantee\b/gi,
    suggestion: 'Use "14-day trial" and "plans from ₹499/month, GST extra".',
  },
  {
    id: 'X-09',
    severity: 'hard',
    label: 'Displaces the accountant',
    pattern: /\breplaces?\s+your\s+CA\b|\bno\s+accountant\s+needed\b/gi,
    suggestion: 'Use "gives your CA cleaner books to work from".',
  },
  {
    id: 'X-11',
    severity: 'hard',
    label: 'Live payments claim',
    pattern: /\bpayments?\s+are\s+live\b|\bsubscriptions?\s+auto-?charge\b/gi,
    suggestion: 'Say "checkout is simulated in the demo".',
  },
  {
    id: 'X-12',
    severity: 'hard',
    label: 'Backup claim',
    pattern: /\byour\s+data\s+is\s+backed\s+up\b/gi,
    suggestion: 'Say "take a JSON backup; clearing browser storage removes demo data".',
  },
  {
    id: 'X-13',
    severity: 'hard',
    label: 'Privacy certification',
    pattern: /\bDPDP\s+compliant\b|\bGDPR\s+compliant\b/gi,
    suggestion: 'Say "we ask for consent before WhatsApp or email updates".',
  },
  {
    id: 'X-14',
    severity: 'hard',
    label: 'Demo credential published',
    pattern: /\b(?:otp|pin)\b[^\n]{0,16}\b\d{4,6}\b|\b(?:123456|9999)\b/gi,
    suggestion: 'Never publish demo OTPs or PINs. Share them only inside a gated flow.',
  },
  {
    id: 'X-15',
    severity: 'hard',
    label: 'Tax outcome promise',
    pattern: /\bguaranteed\s+GST\s+savings?\b|\bavoid\s+penalt(?:y|ies)\b/gi,
    suggestion: 'Show the GST computation instead of promising a saving.',
  },
  {
    id: 'X-17',
    severity: 'hard',
    label: 'Customer invoice generation claim',
    pattern:
      /\bgenerate\s+GST\s+(?:tax\s+)?invoices?\b|\be-?invoice\b|\bprint\s+(?:customer\s+)?invoices?\b/gi,
    suggestion: 'Say "record sales and purchase vouchers"; customer invoice generation is [CONFIRM].',
  },
  {
    id: 'X-04',
    severity: 'soft',
    label: 'Invented social proof',
    pattern: /\btrusted\s+by\s+\d|\bIndia'?s\s+#?1\b|\bbest\s+GST\s+software\b/gi,
    suggestion: 'Use capability statements and the live demo instead of proof you cannot show.',
  },
  {
    id: 'X-05',
    severity: 'soft',
    label: 'Unverified testimonial or award',
    pattern: /\btestimonial\b|\bstar\s+rating\b|\baward-?winning\b/gi,
    suggestion: 'Only quote named customers with written permission.',
  },
  {
    id: 'X-10',
    severity: 'soft',
    label: 'Competitor disparagement',
    pattern: /\bTally\s+is\s+outdated\b|\bbetter\s+than\s+BUSY\b/gi,
    suggestion: 'Use "keyboard-first entry" and "import a BUSY-style .DAT export".',
  },
  {
    id: 'X-16',
    severity: 'soft',
    label: 'HSN overclaim',
    pattern: /\bHSN\s+on\s+every\s+line\b/gi,
    suggestion: 'Say "taxable value and GST rate on every line"; HSN capture is [CONFIRM].',
  },
  {
    id: 'PLACEHOLDER',
    severity: 'soft',
    label: 'Unresolved placeholder',
    pattern: /\[CONFIRM[^\]]*\]/gi,
    suggestion: 'Replace the placeholder before this post leaves draft.',
  },
];

export function lintText(text: string, field = 'copy'): ClaimViolation[] {
  if (!text.trim()) return [];
  const found: ClaimViolation[] = [];
  for (const rule of CLAIM_RULES) {
    rule.pattern.lastIndex = 0;
    const matches = text.match(rule.pattern);
    if (!matches) continue;
    for (const match of new Set(matches)) {
      found.push({
        ruleId: rule.id,
        severity: rule.severity,
        field,
        match,
        message: rule.label,
        suggestion: rule.suggestion,
      });
    }
  }
  return found;
}

export function lintPost(value: {
  hook: string;
  caption: string;
  cta: string;
  hashtags: string[];
}): ClaimViolation[] {
  const violations = [
    ...lintText(value.hook, 'hook'),
    ...lintText(value.caption, 'caption'),
    ...lintText(value.cta, 'cta'),
    ...lintText(value.hashtags.join(' '), 'hashtags'),
  ];
  const seen = new Set<string>();
  return violations.filter((violation) => {
    const key = `${violation.ruleId}:${violation.field}:${violation.match.toLowerCase()}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function hasHardViolation(violations: ClaimViolation[]): boolean {
  return violations.some((violation) => violation.severity === 'hard');
}

export function logKindForStatus(status: string): PostLogKind {
  if (status === 'published') return 'published';
  if (status === 'completed') return 'completed';
  return 'edited';
}
