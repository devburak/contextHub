import { describe, expect, it } from 'vitest';
import { cleanMenuIcon } from './menuIcon.js';
import Menu from './models/Menu.js';

const svg = (inside, attributes = 'viewBox="0 0 24 24"') => `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}>${inside}</svg>`;

describe('menu icon cleaning', () => {
  it('keeps the drawing and its colors', () => {
    const icon = svg('<g transform="translate(1 2)"><path d="M4 5h16" stroke="#123456"/></g><circle cx="3" cy="4" r="1.5"/>', 'viewBox="0 0 24 24" fill="none"');
    expect(cleanMenuIcon(`<?xml version="1.0"?><!-- made by hand -->\n${icon}`)).toBe(icon);
    expect(cleanMenuIcon(cleanMenuIcon(icon))).toBe(icon);
    expect(cleanMenuIcon(svg('<path style="fill:none;stroke:#000" d="M0 0"/>', 'width="16" height="16px"'))).toBe(svg('<path d="M0 0" fill="none" stroke="#000"/>', 'viewBox="0 0 16 16"'));
  });

  it.each([
    ['script', '<script>alert(1)</script>'],
    ['nested foreign content', '<foreignObject><div><path d="M9 9"/></div></foreignObject>'],
    ['style', '<style>path{fill:url(https://a.example)}</style>'],
    ['image', '<image href="https://a.example/x.png"/>'],
    ['use', '<use href="https://a.example/x.svg#a"/>'],
    ['animation', '<animate attributeName="href" to="javascript:alert(1)"/>'],
  ])('drops %s', (_name, inside) => {
    expect(cleanMenuIcon(svg(`${inside}<path d="M1 1"/>`))).toBe(svg('<path d="M1 1"/>'));
  });

  it('drops attributes that do more than draw', () => {
    expect(cleanMenuIcon(svg('<path onclick="alert(1)" id="a" fill="url(#x)" d="M1 1"/>', 'onload="alert(1)" viewBox="0 0 24 24"'))).toBe(svg('<path d="M1 1"/>'));
    expect(cleanMenuIcon(svg('<path d="M1 1&quot; onload=&quot;x"/>'))).toBe(svg('<path/>'));
  });

  it.each([
    [''], [undefined], [{}], ['fa fa-home'], ['<img src=x onerror=alert(1)>'], [svg('')], ['<svg><path d="M1 1"/></svg>'],
    [svg(`<path d="M${'1 '.repeat(3000)}"/>`)],
  ])('returns nothing for %s', (value) => {
    expect(cleanMenuIcon(value)).toBe('');
  });

  it('cleans an icon however the item is written', () => {
    const icon = svg('<path onclick="x" d="M1 1"/>');
    const menu = new Menu({ name: 'a', slug: 'a', items: [{ title: 'A', iconSvg: icon }] });
    expect(menu.items[0].iconSvg).toBe(svg('<path d="M1 1"/>'));
    menu.items = [{ title: 'B', iconSvg: '<script>', badge: ' New ', highlight: true }];
    expect(menu.getTree()[0]).toMatchObject({ title: 'B', iconSvg: '', badge: 'New', highlight: true });
    Object.assign(menu.items[0], { iconSvg: icon });
    expect(menu.items[0].iconSvg).toBe(svg('<path d="M1 1"/>'));
  });
});
