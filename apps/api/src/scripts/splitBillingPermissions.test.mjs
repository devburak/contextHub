import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const { splitBillingPermissions } = require('./splitBillingPermissions.js');

const collection = (count) => ({
  countDocuments: vi.fn().mockResolvedValue(count),
  updateMany: vi.fn().mockResolvedValue({ modifiedCount: count }),
});

describe('billing permission migration', () => {
  it('changes nothing in a dry run', async () => {
    const [roles, memberships] = [collection(2), collection(1)];
    expect(await splitBillingPermissions({ roles, memberships }))
      .toEqual({ apply: false, matched: { roles: 2, memberships: 1 }, updated: { roles: 0, memberships: 0 } });
    expect(roles.updateMany).not.toHaveBeenCalled();
    expect(memberships.updateMany).not.toHaveBeenCalled();
  });

  it('adds the manage permission only where viewing is granted without it', async () => {
    const [roles, memberships] = [collection(2), collection(0)];
    expect((await splitBillingPermissions({ apply: true, roles, memberships })).updated).toEqual({ roles: 2, memberships: 0 });
    expect(roles.updateMany).toHaveBeenCalledWith(
      { permissions: { $in: ['billing:view'], $nin: ['billing:manage'] } },
      { $addToSet: { permissions: 'billing:manage' } },
    );
  });
});
