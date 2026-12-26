import { describe, expect, it } from 'vitest';

import permissions from './permissions.js';

const { expandPermissions, filterPermissionsByScopes } = permissions;

describe('permission expansion', () => {
  it('does not turn viewing billing into managing it', () => {
    expect(expandPermissions(['billing:view'])).toEqual(['billing:view']);
    expect(expandPermissions(['billing:manage']).sort()).toEqual(['billing:manage', 'billing:view']);
  });

  it('still treats every part of another area as managing it', () => {
    expect(expandPermissions(['menus:view', 'menus:create', 'menus:update', 'menus:delete'])).toContain('menus:manage');
  });
});

describe('API token permission scope filtering', () => {
  it('allows dotted extension read permissions with a read scope', () => {
    expect(filterPermissionsByScopes([
      'semanticSearch.related.read',
      'semanticSearch.related.manage',
    ], ['read'])).toEqual(['semanticSearch.related.read']);
  });

  it('requires a write scope for extension management and query permissions', () => {
    expect(filterPermissionsByScopes([
      'semanticSearch.related.read',
      'semanticSearch.related.manage',
      'semanticSearch.query',
    ], ['write'])).toEqual([
      'semanticSearch.related.read',
      'semanticSearch.related.manage',
      'semanticSearch.query',
    ]);
  });
});
