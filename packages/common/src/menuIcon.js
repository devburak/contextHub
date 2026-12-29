/**
 * Custom menu icons arrive as SVG text. They are not stored as given: only the
 * drawing elements and attributes below are written again, everything else is dropped.
 * A site that prints the icon must still treat it as untrusted.
 */
const MAX_INPUT = 20_000;
const MAX_ICON = 4096;

const NUMBER = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?(?:px)?$/i;
const NUMBERS = /^[-+\d.eE,\s]+$/;
const COLOR = /^(?:none|currentcolor|[a-z]{3,20}|#[\da-f]{3,8}|rgba?\([\d.,%\s/]+\))$/i;
const TRANSFORM = /^(?:(?:matrix|translate|scale|rotate|skewX|skewY)\([-+\d.eE,\s]+\)[\s,]*)+$/;

const PAINT = {
  fill: COLOR, stroke: COLOR, 'stroke-width': NUMBER, 'stroke-miterlimit': NUMBER, opacity: NUMBER,
  'fill-opacity': NUMBER, 'stroke-opacity': NUMBER, 'fill-rule': /^(?:nonzero|evenodd)$/,
  'clip-rule': /^(?:nonzero|evenodd)$/, 'stroke-linecap': /^(?:butt|round|square)$/,
  'stroke-linejoin': /^(?:miter|round|bevel)$/,
};
const numeric = (...names) => Object.fromEntries(names.map((name) => [name, NUMBER]));
const SHAPES = {
  path: { d: /^[MmZzLlHhVvCcSsQqTtAaeE\d+\-.,\s]+$/ },
  circle: numeric('cx', 'cy', 'r'),
  ellipse: numeric('cx', 'cy', 'rx', 'ry'),
  rect: numeric('x', 'y', 'width', 'height', 'rx', 'ry'),
  line: numeric('x1', 'y1', 'x2', 'y2'),
  polyline: { points: NUMBERS },
  polygon: { points: NUMBERS },
};

const TAG = /<(\/?)([a-z][\w:-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/gi;
const ATTRIBUTE = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

function attributesOf(source, allowed) {
  const given = new Map();
  for (const [, name, double, single] of source.matchAll(ATTRIBUTE)) given.set(name, (double ?? single).trim());
  // Drawing programs often write colors as `style="fill:none"`.
  for (const rule of (given.get('style') || '').split(';')) {
    const at = rule.indexOf(':');
    if (at > 0) given.set(rule.slice(0, at).trim(), rule.slice(at + 1).trim());
  }
  return Object.entries(allowed)
    .filter(([name, pattern]) => given.has(name) && pattern.test(given.get(name)))
    .map(([name]) => ` ${name}="${given.get(name)}"`)
    .join('');
}

function viewBoxOf(source) {
  const read = (name) => new RegExp(`(?:^|\\s)${name}\\s*=\\s*["']([^"']*)["']`).exec(source)?.[1].trim();
  const box = (read('viewBox') || '').split(/[\s,]+/).map(Number);
  if (box.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0) return box.join(' ');
  const [width, height] = ['width', 'height'].map((name) => Number.parseFloat(read(name)));
  return width > 0 && height > 0 ? `0 0 ${width} ${height}` : undefined;
}

/** The cleaned icon, or an empty string when nothing drawable is left. */
function cleanMenuIcon(value) {
  if (typeof value !== 'string' || value.length > MAX_INPUT) return '';
  const source = value.replace(/<!--[\s\S]*?-->/g, '');
  let output = '';
  let viewBox;
  let shapes = 0;
  let skipped = 0; // Depth inside an element that is dropped with its content.
  const open = [];
  for (const [, closing, tag, attributes, selfClosing] of source.matchAll(TAG)) {
    if (skipped > 0) {
      if (closing) skipped -= 1;
      else if (!selfClosing) skipped += 1;
    } else if (viewBox === undefined) {
      if (tag !== 'svg' || closing) return '';
      viewBox = viewBoxOf(attributes);
      if (!viewBox || selfClosing) return '';
      output = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}"${attributesOf(attributes, PAINT)}>`;
    } else if (closing) {
      if (tag === 'g' && open.pop()) output += '</g>';
    } else if (tag === 'g') {
      output += `<g${attributesOf(attributes, { ...PAINT, transform: TRANSFORM })}>`;
      if (selfClosing) output += '</g>';
      else open.push(tag);
    } else if (Object.hasOwn(SHAPES, tag)) {
      output += `<${tag}${attributesOf(attributes, { ...SHAPES[tag], ...PAINT, transform: TRANSFORM })}/>`;
      shapes += 1;
      if (!selfClosing) skipped = 1;
    } else if (!selfClosing) skipped = 1;
  }
  output += `${'</g>'.repeat(open.length)}</svg>`;
  return shapes > 0 && output.length <= MAX_ICON ? output : '';
}

module.exports = { cleanMenuIcon };
