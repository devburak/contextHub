const path = require('path');
const dotenv = require('dotenv');
const { database, Membership, Role } = require('@contexthub/common');

dotenv.config({ path: path.resolve(__dirname, '../../../../.env') });

// Viewing billing used to include managing it. This writes that access down for
// the roles that have it, so that they keep it once the two are separate. Run it
// once, before the release that separates them: later it would also extend roles
// that were deliberately given the view permission only.
const VIEW_ONLY = { permissions: { $in: ['billing:view'], $nin: ['billing:manage'] } };

async function splitBillingPermissions({
  apply = false,
  roles = Role.collection,
  memberships = Membership.collection,
} = {}) {
  const summary = { apply, matched: {}, updated: {} };
  for (const [name, collection] of Object.entries({ roles, memberships })) {
    summary.matched[name] = await collection.countDocuments(VIEW_ONLY);
    summary.updated[name] = apply
      ? (await collection.updateMany(VIEW_ONLY, { $addToSet: { permissions: 'billing:manage' } })).modifiedCount
      : 0;
  }
  return summary;
}

async function main(argv = process.argv.slice(2)) {
  await database.connectDB();
  try {
    const summary = await splitBillingPermissions({ apply: argv.includes('--apply') });
    console.log(JSON.stringify(summary, null, 2));
    if (!summary.apply) console.log('Dry run only. Re-run with --apply to update the matched documents.');
    return summary;
  } finally {
    await database.disconnectDB();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error('[BillingPermissionMigration] failed:', error);
    process.exitCode = 1;
  });
}

module.exports = { main, splitBillingPermissions };
