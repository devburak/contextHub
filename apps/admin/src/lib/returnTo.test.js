import { describe, expect, it } from 'vitest'
import {
  checkoutReturnTo,
  loginPathFor,
  readCheckoutIntent,
  requestedReturnTo,
  returnToFromLocation,
  safeReturnTo,
  signupPathFor,
  tenantCreationPathFor,
  tenantSelectionPathFor,
} from './returnTo.js'

describe('checkout return navigation', () => {
  it('keeps a validated plan and interval through login and signup', () => {
    const returnTo = checkoutReturnTo('promax', 'year')

    expect(returnTo).toBe('/faturalandirma?plan=promax&interval=year')
    expect(loginPathFor(returnTo)).toContain(encodeURIComponent(returnTo))
    expect(signupPathFor(returnTo)).toContain(encodeURIComponent(returnTo))
    expect(tenantCreationPathFor(returnTo)).toBe('/varliklar/yeni?plan=promax&interval=year')
  })

  it('comes back to the page that was opened before signing in', () => {
    const page = { pathname: '/semantic-search', search: '?a=1&b=2' }
    const login = new URL(loginPathFor(returnToFromLocation(page)), 'https://admin.example')

    expect(login.pathname).toBe('/login')
    expect(login.searchParams.get('returnTo')).toBe('/semantic-search?a=1&b=2')
    // Choosing a tenant after the login keeps the same page, not the login page.
    expect(tenantSelectionPathFor(returnToFromLocation(login)))
      .toBe(`/select-tenant?returnTo=${encodeURIComponent('/semantic-search?a=1&b=2')}`)
    expect(loginPathFor(returnToFromLocation({ pathname: '/' }))).toBe('/login')
    expect(returnToFromLocation({ pathname: '/login', search: '?returnTo=//evil.example' })).toBe('')
  })

  it('continues to the requested page once a tenant is chosen', () => {
    expect(requestedReturnTo({ search: '?returnTo=%2Fsemantic-search%3Fa%3D1' })).toBe('/semantic-search?a=1')
    expect(requestedReturnTo({ state: { returnTo: '/forms' } })).toBe('/forms')
    expect(requestedReturnTo({ search: '?returnTo=https://evil.example' })).toBe('')
    expect(requestedReturnTo({})).toBe('')
  })

  it('rejects external redirects and unknown catalog values', () => {
    expect(safeReturnTo('//evil.example/path')).toBe('')
    expect(safeReturnTo('https://evil.example/path')).toBe('')
    expect(readCheckoutIntent('?plan=enterprise&interval=weekly')).toEqual({
      planSlug: '',
      interval: 'month',
    })
  })
})
