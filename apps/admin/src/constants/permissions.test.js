import { describe, expect, it } from 'vitest'
import { expandPermissions, normalizePermissionsForSave, stripManagePermissions } from './permissions.js'

describe('permissions in the role form', () => {
  it('keeps viewing and managing billing apart', () => {
    expect(normalizePermissionsForSave(['billing:view'])).toEqual(['billing:view'])
    expect(normalizePermissionsForSave(['billing:manage']).sort()).toEqual(['billing:manage', 'billing:view'])
    expect(stripManagePermissions(expandPermissions(['billing:view']))).toEqual(['billing:view'])
    expect(stripManagePermissions(expandPermissions(['billing:manage'])).sort()).toEqual(['billing:manage', 'billing:view'])
  })

  it('still derives the other manage permissions from their parts', () => {
    const settings = ['settings:view', 'settings:update']
    expect(normalizePermissionsForSave(settings)).toContain('settings:manage')
    expect(normalizePermissionsForSave(['settings:view', 'settings:manage'])).toEqual(['settings:view'])
    expect(stripManagePermissions(expandPermissions(['settings:manage'])).sort()).toEqual([...settings].sort())
  })
})
