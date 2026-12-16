import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { postgis } from "@electric-sql/pglite-postgis";

// Volatile WASM database only. No socket, disk path or external connection.
const db = new PGlite("memory://", { extensions: { postgis } });
try {
  await db.exec("CREATE EXTENSION postgis");
  const { rows } = await db.query(await readFile(new URL("./probe.sql", import.meta.url), "utf8"));
  assert.equal(rows[0].srid, 4326);
  console.log(rows[0]);
} finally {
  await db.close();
}
