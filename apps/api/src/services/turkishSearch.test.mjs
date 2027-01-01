import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const common = require('@contexthub/common');
const collectionTypeService = require('./collectionTypeService');

const tenantId = '64b000000000000000000001';
const formId = '64b000000000000000000002';

/** Stops the query before the database and returns the filter it was given. */
async function filterOf(Model, run) {
  const stop = new Error('captured');
  const find = vi.spyOn(Model, 'find').mockImplementation(() => { throw stop; });
  vi.spyOn(Model, 'countDocuments').mockResolvedValue(0);
  await expect(run()).rejects.toBe(stop);
  return find.mock.calls[0][0];
}

const conditions = (filter, field) => [filter, ...(filter.$or ?? []), ...(filter.$and ?? [])].map((part) => part[field]).filter(Boolean);

function expectTurkishMatch(filter, fields) {
  for (const field of fields) {
    const [condition] = conditions(filter, field);
    const matches = (text) => new RegExp(condition.$regex, condition.$options).test(text);
    expect(matches('ISTANBUL (1)'), field).toBe(true);
    expect(matches('İstanbul (1)'), field).toBe(true);
    expect(matches('istanbul (1)'), field).toBe(true);
    expect(matches('istanbul 1'), field).toBe(false);
  }
}

const search = 'İSTANBUL (1)';

describe('Turkish letters in list searches', () => {
  let collectionEntryService;

  beforeEach(() => {
    vi.spyOn(collectionTypeService, 'getCollectionType').mockResolvedValue({
      fields: [{ key: 'city', type: 'string', settings: {} }], settings: {},
      toObject() { return { fields: this.fields, settings: this.settings }; },
    });
    delete require.cache[require.resolve('./collectionEntryService')];
    collectionEntryService = require('./collectionEntryService');
  });
  afterEach(() => vi.restoreAllMocks());

  it('galleries', async () => {
    const service = require('./galleryService');
    const filter = await filterOf(common.Gallery, () => service.listGalleries({ tenantId, search }));
    expectTurkishMatch(filter, ['title']);
  });

  it('menus', async () => {
    const service = require('./menuService');
    const filter = await filterOf(common.Menu, () => service.listMenus(tenantId, { search }));
    expectTurkishMatch(filter, ['name', 'slug']);
  });

  it('campaigns', async () => {
    const service = require('./placementService');
    const filter = await filterOf(common.PlacementDefinition, () => service.listPlacements({ tenantId, search }));
    expectTurkishMatch(filter, ['name', 'slug', 'description']);
  });

  it('forms', async () => {
    const service = require('./formService');
    const filter = await filterOf(common.FormDefinition, () => service.list({ tenantId, filters: { search } }));
    expectTurkishMatch(filter, ['title.en', 'title.tr', 'slug']);
  });

  it('files received by a form', async () => {
    const service = require('./formUploadService');
    const filter = await filterOf(common.FormUpload, () => service.listFormFiles({ tenantId, formId, filters: { search } }));
    expectTurkishMatch(filter, ['originalName']);
  });

  it('collection entries', async () => {
    const filter = await filterOf(common.CollectionEntry, () => (
      collectionEntryService.listEntries({ tenantId, collectionKey: 'places', query: { q: search } })
    ));
    expectTurkishMatch(filter, ['indexed.title', 'data.city']);
  });

  it('collection queries with LIKE', async () => {
    const filter = await filterOf(common.CollectionEntry, () => collectionEntryService.runCollectionQuery({
      tenantId, payload: { collection: 'places', where: [['city', 'LIKE', search]] },
    }));
    expectTurkishMatch(filter, ['data.city']);
  });
});
