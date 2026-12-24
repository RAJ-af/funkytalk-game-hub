// Tolerant reader for `game:act`. The server stays the referee (games/*.js validate everything);
// this only understands what the client MEANT, so small naming differences (ROLL, roll_dice, tokenIndex...) do not
// make a dice tap "disappear". Anything it cannot understand still ends in `bad_action`, with a hint and what was seen.
const squash = (s) => String(s).toLowerCase().replace(/[^a-z]/g, '');
const ALIASES = {
  roll: ['roll', 'rolldice', 'dice', 'diceroll', 'throwdice', 'throw'],
  move: ['move', 'movetoken', 'movepawn', 'token', 'pawn', 'select', 'selecttoken', 'tap'],
  place: ['place', 'placemark', 'mark', 'tap', 'play', 'cell'],
  shoot: ['shoot', 'strike', 'flick', 'shot'],
};
const GAME_TYPES = { ludo: ['roll', 'move'], snakes: ['roll'], xo: ['place'], carrom: ['shoot'] };
const HINTS = {
  ludo: 'game:act {action:{type:"roll"}} then {action:{type:"move",token:0..3}}',
  snakes: 'game:act {action:{type:"roll"}}',
  xo: 'game:act {action:{type:"place",cell:0..8}}',
  carrom: 'game:act {action:{type:"shoot",x,angle,power}}',
};
const TYPE_KEYS = ['type', 'kind', 'name', 'action', 'act', 'op', 'cmd', 'event', 't'];
const num = (v) => (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : v);
const first = (a, keys) => { for (const k of keys) if (a[k] !== undefined && a[k] !== null) return a[k]; return undefined; };

function typeOf(a, allowed) {
  for (const k of TYPE_KEYS) {
    if (typeof a[k] !== 'string') continue;
    const s = squash(a[k]);
    for (const c of allowed) if (s === c || ALIASES[c].includes(s)) return c;
  }
  for (const c of allowed) if (Object.keys(a).some((k) => squash(k) === c)) return c; // {roll:true} / {move:{token:2}}
  return null;
}

function normalizeAction(raw, game) {
  const allowed = GAME_TYPES[game] || [];
  let a = raw;
  if (typeof a === 'string' && a.trim().startsWith('{')) { try { a = JSON.parse(a); } catch { /* plain string */ } }
  if (typeof a === 'string') a = { type: a };
  if (!a || typeof a !== 'object' || Array.isArray(a)) return null;
  const type = typeOf(a, allowed);
  if (!type) return null;
  const inner = a[type] && typeof a[type] === 'object' ? a[type] : {};
  const src = { ...a, ...inner };
  const out = { type };
  if (type === 'move') out.token = num(first(src, ['token', 'tokenIndex', 'token_index', 'tokenId', 'token_id', 'pawn', 'pawnIndex', 'index', 'i', 'id']));
  if (type === 'place') out.cell = num(first(src, ['cell', 'index', 'i', 'pos', 'position', 'square', 'idx']));
  if (type === 'shoot') for (const k of ['x', 'angle', 'power']) if (src[k] !== undefined) out[k] = num(src[k]);
  return out;
}

// Safe one-line description for logs: short enum-like values only, keys of objects, never free text.
function describeAction(a) {
  if (a === undefined) return 'missing';
  if (a === null) return 'null';
  if (typeof a === 'string') return `string(${a.slice(0, 20).replace(/[^\w:. -]/g, '?')})`;
  if (typeof a !== 'object') return typeof a;
  if (Array.isArray(a)) return `array(${a.length})`;
  const keys = Object.keys(a).slice(0, 8);
  const t = TYPE_KEYS.map((k) => a[k]).find((v) => typeof v === 'string');
  return `{${keys.join(',')}${t !== undefined ? ` type=${String(t).slice(0, 20).replace(/[^\w:. -]/g, '?')}` : ''}}`;
}

module.exports = { normalizeAction, describeAction, HINTS };
