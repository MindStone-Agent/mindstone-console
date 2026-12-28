/**
 * The ban store, failing (console #376, #378). Both ban stores (the ban log and checkBan's cache)
 * keep their records in the `logs` collection through the real store client (`keyvMongo`). Here the
 * MongoDB driver's calls on that collection reject as a lost connection does, so the real store
 * client and Keyv run above a store that can't be read. Every other collection still answers.
 *
 * `keys` picks which records fail, by their stored key (`BANS:<id>` in the ban log,
 * `ban-cache-v2:<kind>:<id>` in the cache); by default every record does. `writes` also fails the
 * store's writes and deletes, and `reads: false` leaves the reads answering.
 */
const { Collection, MongoNetworkError } = require('mongodb');

const BAN_COLLECTION = 'logs';
const spies = [];

/** The key a store client call names, as `keyvMongo` names it: `{ key: { $eq: key } }`. */
const keyOf = (filter) => {
  const key = filter?.key?.$eq;
  return typeof key === 'string' ? key : '';
};

const breakBanStore = ({ keys = () => true, writes = false, reads = true } = {}) => {
  const methods = [...(reads ? ['findOne'] : []), ...(writes ? ['updateOne', 'deleteOne'] : [])];
  for (const method of methods) {
    const original = Collection.prototype[method];
    const spy = jest.spyOn(Collection.prototype, method).mockImplementation(function (
      filter,
      ...rest
    ) {
      if (this.collectionName === BAN_COLLECTION && keys(keyOf(filter))) {
        return Promise.reject(new MongoNetworkError('connection to the ban store was lost'));
      }
      return original.call(this, filter, ...rest);
    });
    spies.push(spy);
  }
};

const mendBanStore = () => {
  while (spies.length > 0) {
    spies.pop().mockRestore();
  }
};

/** Matchers for `keys`: one account's ban log record, or the ban cache's records only. */
const banLogRecordOf = (id) => (key) => key === `BANS:${id}`;
const banCacheRecords = (key) => key.startsWith('ban-cache-v2:');
/** The record fails from its second read on: the first reader (checkBan) reads it, later ones can't. */
const afterFirstRead = (match) => {
  let reads = 0;
  return (key) => match(key) && ++reads > 1;
};

module.exports = {
  breakBanStore,
  mendBanStore,
  banLogRecordOf,
  banCacheRecords,
  afterFirstRead,
};
