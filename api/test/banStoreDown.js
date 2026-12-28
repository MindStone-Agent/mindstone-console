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
const { inspect } = require('node:util');
const { Collection, MongoNetworkError } = require('mongodb');

const BAN_COLLECTION = 'logs';
/** The store's address, as a driver's connection error names it in its message and stack. */
const STORE_ADDRESS = '127.0.0.1:27999';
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
        return Promise.reject(new MongoNetworkError(`connect ECONNREFUSED ${STORE_ADDRESS}`));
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
const afterFirstRead = (match) => fromRead(2, match);
/** The record fails from its `n`th read on; the reads before it answer. */
const fromRead = (n, match) => {
  let reads = 0;
  return (key) => match(key) && ++reads >= n;
};

/** An IP's ban log record, and an IP's ban cache record. */
const ipLogRecordOf = (ip) => (key) => key === `BANS:${ip}`;
const ipCacheRecordOf = (ip) => (key) => key === `ban-cache-v2:ip:${ip}`;

/**
 * Every logger call, at any level, whose arguments carry the store's address: in a message, a
 * stack, a cause or any field. A ban store error leaves the store with its kind and status only,
 * so this is empty.
 */
const storeDetailsLogged = (logger) =>
  ['error', 'warn', 'info', 'debug']
    .flatMap((level) => logger[level]?.mock?.calls ?? [])
    .filter((args) => inspect(args, { depth: 10 }).includes(STORE_ADDRESS));

module.exports = {
  STORE_ADDRESS,
  breakBanStore,
  mendBanStore,
  banLogRecordOf,
  banCacheRecords,
  ipLogRecordOf,
  ipCacheRecordOf,
  afterFirstRead,
  fromRead,
  storeDetailsLogged,
};
