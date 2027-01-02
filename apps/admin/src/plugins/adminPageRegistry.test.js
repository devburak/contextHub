import { describe, expect, it } from 'vitest'
import { createElement } from 'react'

import {
  navigationFromAdminPages,
  tenantTabsFromAdminPages,
  validateAdminPluginContributions,
  validateAdminPluginPages
} from './adminPageRegistry.js'

describe('admin plugin page registry', () => {
  it('validates pages and produces ordered navigation', () => {
    const pages = validateAdminPluginPages([
      {
        id: 'semantic-search.main',
        path: '/semantic-search',
        element: createElement('div'),
        permission: 'semanticSearch.configure',
        menu: { id: 'semantic-search', name: 'Semantik Arama', order: 55 }
      }
    ])

    expect(navigationFromAdminPages(pages)).toEqual([
      expect.objectContaining({
        id: 'semantic-search',
        href: '/semantic-search',
        permission: 'semanticSearch.configure'
      })
    ])
  })

  it('validates profile tabs', () => {
    const tab = { id: 'extra', label: () => 'Extra', load: async () => null, Content: () => null }
    expect(validateAdminPluginContributions({ profileTabs: [tab] }).profileTabs[0]).toMatchObject({ id: 'extra', Summary: null, order: 100 })
    expect(validateAdminPluginContributions([]).profileTabs).toEqual([])
    expect(() => validateAdminPluginContributions({ profileTabs: [{ ...tab, id: 'security' }] })).toThrow(/collision/)
    expect(() => validateAdminPluginContributions({ profileTabs: [{ ...tab, load: undefined }] })).toThrow(/load/)
  })

  it('normalizes tenant tabs and content extension slots', () => {
    const contributions = validateAdminPluginContributions({
      pages: [{
        id: 'semantic-search.settings',
        path: '/semantic-search',
        element: createElement('div'),
        feature: 'search.semantic',
        tenantTab: { label: 'Semantik Arama', order: 30 }
      }],
      contentSearch: [{ id: 'semantic-search.results', element: createElement('div') }],
      contentEditorPanels: [{ id: 'semantic-search.related', element: createElement('div') }]
    })

    expect(tenantTabsFromAdminPages(contributions.pages)).toEqual([
      expect.objectContaining({ label: 'Semantik Arama', to: '/semantic-search' })
    ])
    expect(contributions.contentSearch).toHaveLength(1)
    expect(contributions.contentEditorPanels).toHaveLength(1)
  })

  it('keeps a plugin navigation item inside its declared core menu group', () => {
    const pages = validateAdminPluginPages([{
      id: 'tenant-backup.settings',
      path: '/tenant-backup',
      element: createElement('div'),
      permission: 'tenantBackup.configure',
      feature: 'tenant.backup',
      menu: {
        id: 'tenant-backup',
        name: 'Yedekleme',
        order: 40,
        parentId: 'tenants-group'
      }
    }])

    expect(navigationFromAdminPages(pages)).toEqual([
      expect.objectContaining({
        id: 'tenant-backup',
        parentId: 'tenants-group',
        feature: 'tenant.backup'
      })
    ])
  })

  it('fails fast on core and plugin collisions', () => {
    expect(() => validateAdminPluginPages([{
      id: 'contents',
      path: '/private-content',
      element: createElement('div')
    }])).toThrow('admin page id collision')

    expect(() => validateAdminPluginPages([{
      id: 'semantic-search.main',
      path: '/contents',
      element: createElement('div')
    }])).toThrow('admin page path collision')
  })
})
