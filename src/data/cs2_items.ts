import names from './names.json';

export const CS2_ITEMS = names as string[];

const CONDITIONS = [
  'Factory New',
  'Minimal Wear',
  'Field-Tested',
  'Well-Worn',
  'Battle-Scarred',
];

const conditionSuffix = new RegExp(
  `\\s*\\((?:${CONDITIONS.map((c) => c.replace('-', '\\\\-')).join('|')})\\)$`
);

function parseName(name: string) {
  let base = name.trim();
  let statTrak = false;
  if (base.startsWith('StatTrak™ ')) {
    statTrak = true;
    base = base.slice('StatTrak™ '.length);
  }
  let condition = '';
  const match = base.match(/\(([^)]+)\)$/);
  if (match && CONDITIONS.includes(match[1])) {
    condition = match[1];
    base = base.replace(conditionSuffix, '').trim();
  }
  return { base, statTrak, condition };
}

const baseSet = new Set<string>();
const conditionMap: Record<string, string[]> = {};

for (const item of CS2_ITEMS) {
  const parsed = parseName(item);
  if (!parsed.base) continue;
  baseSet.add(parsed.base);
  if (parsed.condition) {
    const list = conditionMap[parsed.base] ?? [];
    if (!list.includes(parsed.condition)) list.push(parsed.condition);
    conditionMap[parsed.base] = list;
  }
}

export const BASE_ITEMS = Array.from(baseSet).sort((a, b) => a.localeCompare(b));
export const BASE_TO_CONDITIONS = conditionMap;

export const CONDITIONS_LIST = CONDITIONS;
