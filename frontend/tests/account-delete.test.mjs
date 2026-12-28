import { test } from "node:test";
import assert from "node:assert/strict";
import { clearLocalSettings, deleteMyData } from "../lib/account-delete.mjs";
import { clearLocalData, DB_NAME, TAG_CACHE_DB_NAME } from "../lib/storage.mjs";

function fakeStorage(entries) {
  const map = new Map(Object.entries(entries));
  return {
    map,
    get length() {
      return map.size;
    },
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (k) => map.delete(k),
  };
}

const settings = () => ({
  "golf-tracker-account-v1": "anon",
  "golf-tracker-bag-v1": "[]",
  "golf-tracker-undo-v1": "[]",
  "golf-tracker-lang-v1": "en",
  "golf-tracker-unit-v1": "m",
  "other-site-key": "keep",
});

test("local settings are removed except language and distance unit", () => {
  const storage = fakeStorage(settings());
  clearLocalSettings(storage);
  assert.deepEqual([...storage.map.keys()].sort(), ["golf-tracker-lang-v1", "golf-tracker-unit-v1", "other-site-key"]);
});

test("nothing on the phone is touched unless the server confirms the deletion", async () => {
  for (const fetchImpl of [
    async () => ({ ok: false, status: 503 }),
    async () => {
      throw new Error("offline");
    },
  ]) {
    const storage = fakeStorage(settings());
    let cleared = false;
    const result = await deleteMyData({ storage, fetchImpl, clearData: async () => (cleared = true) });
    assert.equal(result, "server_failed");
    assert.equal(cleared, false);
    assert.equal(storage.length, 6);
  }
});

test("after the server confirms, records and settings on the phone are cleared", async () => {
  const storage = fakeStorage(settings());
  const calls = [];
  let cleared = false;
  const fetchImpl = async (url, init) => {
    calls.push([url, init.method, init.body]);
    return { ok: true };
  };
  assert.equal(await deleteMyData({ storage, fetchImpl, clearData: async () => (cleared = true) }), "done");
  assert.deepEqual(calls, [["/api/v1/account/delete", "POST", '{"confirm":"delete"}']]);
  assert.equal(cleared, true);
  assert.equal(storage.length, 3);
  const failing = async () => {
    throw new Error("blocked");
  };
  assert.equal(await deleteMyData({ storage, fetchImpl, clearData: failing }), "local_failed");
});

test("every local store is emptied", async () => {
  const cleared = [];
  const idb = {
    open(name) {
      const request = {};
      queueMicrotask(() => {
        request.result = {
          transaction(stores) {
            const tx = {
              objectStore: (store) => ({ clear: () => cleared.push(`${name}/${store}`) }),
            };
            queueMicrotask(() => tx.oncomplete());
            return tx;
          },
        };
        request.onsuccess();
      });
      return request;
    },
  };
  await clearLocalData(idb);
  assert.deepEqual(cleared, [
    `${DB_NAME}/tap_records`,
    `${DB_NAME}/device_meta`,
    `${DB_NAME}/upload_state`,
    `${TAG_CACHE_DB_NAME}/tag_bindings`,
  ]);
});
