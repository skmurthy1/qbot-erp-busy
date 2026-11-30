export function uid(prefix = 'nx'): string {
  const random = globalThis.crypto?.randomUUID?.().slice(0, 8) ?? Math.random().toString(16).slice(2, 10);
  return `${prefix}_${random}`;
}

export function slugify(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function generatePassword(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  let password = '';
  for (let index = 0; index < 10; index += 1) {
    password += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return password;
}

export function portalIdFor(sequence: number): string {
  return `NX-${String(1000 + sequence)}`;
}

export function dbNameFor(businessName: string): string {
  const slug = slugify(businessName).replace(/-/g, '_') || 'workspace';
  return `nx_${slug}`.slice(0, 40);
}
